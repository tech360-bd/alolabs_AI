import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireCompanyAuth: vi.fn(),
  checkEndpointLimit: vi.fn(),
  executeCompanyAIChat: vi.fn(),
  loadOwnedConversation: vi.fn(),
  findConversation: vi.fn(),
  createConversation: vi.fn(),
  updateConversation: vi.fn(),
  findMessages: vi.fn(),
  createMessage: vi.fn(),
  beginDigitalHumanAiTurn: vi.fn(),
  saveDigitalHumanAiReply: vi.fn(),
  finishDigitalHumanTurn: vi.fn(),
  readDigitalHumanSession: vi.fn(),
  isDigitalHumanSessionMetadata: vi.fn(),
  CompanyAIError: class CompanyAIError extends Error {
    status: number
    code: string
    constructor(message: string, status: number, code: string) { super(message); this.status = status; this.code = code }
  },
  DigitalHumanSessionError: class DigitalHumanSessionError extends Error {
    status: number
    code: string
    constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code }
  },
}))

vi.mock('@/lib/api-auth', () => ({ requireCompanyAuth: mocks.requireCompanyAuth }))
vi.mock('@/lib/security/rate-limiter', () => ({ checkEndpointLimit: mocks.checkEndpointLimit }))
vi.mock('@/lib/multi-tenant-ai/service', () => ({
  CompanyAIError: mocks.CompanyAIError,
  executeCompanyAIChat: mocks.executeCompanyAIChat,
}))
vi.mock('@/lib/db', () => ({
  db: {
    conversation: {
      findFirst: mocks.findConversation,
      findUnique: mocks.findConversation,
      create: mocks.createConversation,
      update: mocks.updateConversation,
    },
    conversationMessage: {
      findMany: mocks.findMessages,
      create: mocks.createMessage,
    },
  },
}))
vi.mock('@/lib/digital-human/session-store', () => ({
  beginDigitalHumanAiTurn: mocks.beginDigitalHumanAiTurn,
  DigitalHumanSessionError: mocks.DigitalHumanSessionError,
  finishDigitalHumanTurn: mocks.finishDigitalHumanTurn,
  isDigitalHumanSessionMetadata: mocks.isDigitalHumanSessionMetadata,
  readDigitalHumanSession: mocks.readDigitalHumanSession,
  saveDigitalHumanAiReply: mocks.saveDigitalHumanAiReply,
}))

import { GET, POST } from '@/app/api/chat/route'

const sessionId = `dh_session_${'a'.repeat(64)}`
const actor = { userId: 'user-1', companyId: 'company-1', companyRole: 'member' }
const aiResult = {
  response: { content: 'Hello, how can I help?', model: 'test-model', usage: { promptTokens: 3, completionTokens: 4, totalTokens: 7 } },
  requestId: 'request-1', provider: 'test-provider', attempts: 1, fallbackUsed: false,
}

function request(body: unknown) {
  return new NextRequest('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function getRequest(id: string) {
  return new NextRequest(`http://localhost/api/chat?id=${encodeURIComponent(id)}`)
}

describe('Digital Human turns through the existing chat API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireCompanyAuth.mockResolvedValue(actor)
    mocks.checkEndpointLimit.mockResolvedValue({ allowed: true })
    mocks.findConversation.mockResolvedValue({ id: sessionId, userId: actor.userId, companyId: actor.companyId, status: 'active' })
    mocks.createConversation.mockResolvedValue({ id: 'new-conversation' })
    mocks.updateConversation.mockResolvedValue({})
    mocks.findMessages.mockResolvedValue([])
    mocks.createMessage.mockResolvedValue({ id: 'saved-message', createdAt: new Date('2026-12-01T00:00:00Z') })
    mocks.beginDigitalHumanAiTurn.mockResolvedValue(undefined)
    mocks.saveDigitalHumanAiReply.mockResolvedValue({ id: 'saved-ai', createdAt: new Date('2026-12-01T00:00:01Z') })
    mocks.finishDigitalHumanTurn.mockResolvedValue({ sessionId, sequence: 1, status: 'failed' })
    mocks.readDigitalHumanSession.mockResolvedValue({ sessionId, sequence: 1, status: 'cancelled' })
    mocks.isDigitalHumanSessionMetadata.mockReturnValue(false)
    mocks.executeCompanyAIChat.mockResolvedValue(aiResult)
  })

  it('preserves company-shared chat access while keeping Digital Human conversations private to their owner', async () => {
    mocks.findConversation.mockResolvedValueOnce({ id: 'shared-chat', userId: 'user-2', companyId: actor.companyId, status: 'active' })
    const shared = await GET(getRequest('shared-chat'))
    expect(shared.status).toBe(200)
    expect(mocks.findConversation).toHaveBeenLastCalledWith({
      where: { id: 'shared-chat', OR: [{ userId: actor.userId }, { companyId: actor.companyId }] },
      select: expect.any(Object),
    })

    mocks.findConversation.mockResolvedValueOnce(null)
    const privateSession = await GET(getRequest(sessionId))
    expect(privateSession.status).toBe(404)
    expect(mocks.findConversation).toHaveBeenLastCalledWith({
      where: { id: sessionId, userId: actor.userId, companyId: actor.companyId },
      select: expect.any(Object),
    })
  })

  it('claims the durable sequence before AI, sends a real language instruction, and atomically commits the reply', async () => {
    const response = await POST(request({
      message: 'Good morning', conversationId: sessionId, digitalHumanSequence: 1, speechLanguage: 'en-US',
    }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      conversationId: sessionId,
      message: { role: 'agent', content: aiResult.response.content, id: 'saved-ai' },
    })
    expect(mocks.beginDigitalHumanAiTurn).toHaveBeenCalledWith({
      actor: { userId: actor.userId, companyId: actor.companyId }, sessionId, sequence: 1, message: 'Good morning',
    })
    expect(mocks.executeCompanyAIChat).toHaveBeenCalledTimes(1)
    const aiMessages = mocks.executeCompanyAIChat.mock.calls[0]?.[1].messages as Array<{ role: string; content: string }>
    expect(aiMessages[0]?.content).toContain('\n\nThis is a Digital Human spoken-conversation turn.')
    expect(aiMessages[0]?.content).not.toContain('\\n\\nThis is')
    expect(aiMessages.at(-1)).toEqual({ role: 'user', content: 'Good morning' })
    expect(mocks.saveDigitalHumanAiReply).toHaveBeenCalledWith(expect.objectContaining({
      actor: { userId: actor.userId, companyId: actor.companyId }, sessionId, sequence: 1,
      content: aiResult.response.content, model: 'test-model', tokensUsed: 7,
    }))
    expect(mocks.createMessage).not.toHaveBeenCalled()
    expect(mocks.updateConversation).not.toHaveBeenCalled()
  })

  it('instructs the existing AI route to preserve mixed Bangla-English code-switching', async () => {
    const response = await POST(request({
      message: 'Please help me with this report', conversationId: sessionId, digitalHumanSequence: 2, speechLanguage: 'bn-en',
    }))
    expect(response.status).toBe(200)
    const messages = mocks.executeCompanyAIChat.mock.calls[0]?.[1].messages as Array<{ role: string; content: string }>
    expect(messages[0]?.content).toContain('Bangla-English code-switch')
  })

  it('does not invoke AI for an invalid or stale sequence and enforces the spoken-turn size cap', async () => {
    const unsequenced = await POST(request({ message: 'Hello', conversationId: sessionId }))
    expect(unsequenced.status).toBe(400)
    expect(mocks.executeCompanyAIChat).not.toHaveBeenCalled()

    const staleError = new mocks.DigitalHumanSessionError(409, 'STALE_SEQUENCE', 'refresh sequence')
    mocks.beginDigitalHumanAiTurn.mockRejectedValueOnce(staleError)
    const stale = await POST(request({ message: 'Hello', conversationId: sessionId, digitalHumanSequence: 2, speechLanguage: 'en-US' }))
    expect(stale.status).toBe(409)
    expect(mocks.executeCompanyAIChat).not.toHaveBeenCalled()

    const tooLong = await POST(request({
      message: 'a'.repeat(4001), conversationId: sessionId, digitalHumanSequence: 1, speechLanguage: 'en-US',
    }))
    expect(tooLong.status).toBe(400)
    expect(mocks.beginDigitalHumanAiTurn).toHaveBeenCalledTimes(1)
    expect(mocks.executeCompanyAIChat).not.toHaveBeenCalled()
  })

  it('stores an honest AI failure in the durable lifecycle instead of a fake reply', async () => {
    mocks.executeCompanyAIChat.mockRejectedValueOnce(new mocks.CompanyAIError('provider unavailable', 503, 'AI_UNAVAILABLE'))
    const response = await POST(request({
      message: 'What is the weather?', conversationId: sessionId, digitalHumanSequence: 1, speechLanguage: 'bn-BD',
    }))
    const body = await response.json()
    expect(response.status).toBe(503)
    expect(body).toMatchObject({ failed: true, code: 'AI_UNAVAILABLE', conversationId: sessionId })
    expect(body.message).toBeUndefined()
    expect(mocks.finishDigitalHumanTurn).toHaveBeenCalledWith(expect.objectContaining({
      actor: { userId: actor.userId, companyId: actor.companyId }, sessionId, sequence: 1,
      state: 'failed', failureCode: 'ai_unavailable', failureMessage: expect.stringContaining('provider unavailable'),
    }))
    expect(mocks.saveDigitalHumanAiReply).not.toHaveBeenCalled()
    expect(mocks.createMessage).not.toHaveBeenCalled()
  })

  it('returns cancellation when a non-cooperative AI reply loses the durable sequence race', async () => {
    mocks.saveDigitalHumanAiReply.mockRejectedValueOnce(new mocks.DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'cancelled'))
    mocks.finishDigitalHumanTurn.mockRejectedValueOnce(new mocks.DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'already cancelled'))
    const response = await POST(request({
      message: 'Hello', conversationId: sessionId, digitalHumanSequence: 1, speechLanguage: 'en-US',
    }))
    const body = await response.json()
    expect(response.status).toBe(409)
    expect(body).toMatchObject({ code: 'TURN_CANCELLED', cancelled: true, failed: true })
    expect(mocks.readDigitalHumanSession).toHaveBeenCalledWith(
      { userId: actor.userId, companyId: actor.companyId }, sessionId,
    )
    expect(mocks.finishDigitalHumanTurn).toHaveBeenCalledWith(expect.objectContaining({ state: 'failed' }))
  })

  it('checks conversation ownership against both the authenticated user and tenant', async () => {
    mocks.findConversation.mockResolvedValueOnce(null)
    const response = await POST(request({
      message: 'Hello', conversationId: sessionId, digitalHumanSequence: 1, speechLanguage: 'en-US',
    }))
    expect(response.status).toBe(404)
    expect(mocks.beginDigitalHumanAiTurn).not.toHaveBeenCalled()
    expect(mocks.executeCompanyAIChat).not.toHaveBeenCalled()
  })
})
