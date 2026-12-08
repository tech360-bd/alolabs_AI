import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const deps = vi.hoisted(() => ({
  requireCompanyAuth: vi.fn(),
  checkRateLimit: vi.fn(),
  openDigitalHumanSession: vi.fn(),
  readDigitalHumanSession: vi.fn(),
  startDigitalHumanTurn: vi.fn(),
  heartbeatDigitalHumanTurn: vi.fn(),
  recoverDigitalHumanTurn: vi.fn(),
  finishDigitalHumanTurn: vi.fn(),
  DigitalHumanSessionError: class DigitalHumanSessionError extends Error {
    status: number
    code: string
    constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code }
  },
}))

vi.mock('@/lib/api-auth', () => ({ requireCompanyAuth: deps.requireCompanyAuth }))
vi.mock('@/lib/api/rate-limit', () => ({ checkRateLimit: deps.checkRateLimit }))
vi.mock('@/lib/digital-human/session-store', () => ({
  DigitalHumanSessionError: deps.DigitalHumanSessionError,
  openDigitalHumanSession: deps.openDigitalHumanSession,
  readDigitalHumanSession: deps.readDigitalHumanSession,
  startDigitalHumanTurn: deps.startDigitalHumanTurn,
  heartbeatDigitalHumanTurn: deps.heartbeatDigitalHumanTurn,
  recoverDigitalHumanTurn: deps.recoverDigitalHumanTurn,
  finishDigitalHumanTurn: deps.finishDigitalHumanTurn,
}))

import { GET, POST } from '@/app/api/digital-human/session/route'

function request(body: unknown) {
  return new NextRequest('http://localhost/api/digital-human/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const session = { sessionId: `dh_session_${'a'.repeat(64)}`, sequence: 1, status: 'capturing' }

describe('authenticated Digital Human session API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    deps.requireCompanyAuth.mockResolvedValue({ userId: 'user-1', companyId: 'company-1' })
    deps.checkRateLimit.mockResolvedValue({ allowed: true, resetAt: Date.now() + 60_000 })
    deps.openDigitalHumanSession.mockResolvedValue(session)
    deps.startDigitalHumanTurn.mockResolvedValue(session)
    deps.heartbeatDigitalHumanTurn.mockResolvedValue(session)
    deps.recoverDigitalHumanTurn.mockResolvedValue({ ...session, status: 'recovered' })
    deps.finishDigitalHumanTurn.mockResolvedValue(session)
  })

  it('requires company authentication and applies an abuse-sensitive per-user limit', async () => {
    deps.requireCompanyAuth.mockRejectedValueOnce(new Error('Unauthorized'))
    expect((await POST(request({ action: 'open' }))).status).toBe(401)
    expect(deps.checkRateLimit).not.toHaveBeenCalled()

    deps.checkRateLimit.mockResolvedValueOnce({ allowed: false, resetAt: Date.now() + 20_000 })
    const limited = await POST(request({ action: 'open' }))
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBeTruthy()
    expect(deps.checkRateLimit).toHaveBeenLastCalledWith('digital-human:session:company-1:user-1', 120, { abuseSensitive: true })
    expect(deps.openDigitalHumanSession).not.toHaveBeenCalled()
  })

  it('rejects unknown fields and malformed actions before calling the session store', async () => {
    const response = await POST(request({ action: 'open', companyId: 'attacker-tenant' }))
    expect(response.status).toBe(400)
    expect(deps.openDigitalHumanSession).not.toHaveBeenCalled()
  })

  it('passes the authenticated owner and expected sequence to session lifecycle operations', async () => {
    const started = await POST(request({
      action: 'start', sessionId: session.sessionId, expectedSequence: 0, language: 'bn-BD',
    }))
    expect(started.status).toBe(200)
    expect(deps.startDigitalHumanTurn).toHaveBeenCalledWith({
      actor: { userId: 'user-1', companyId: 'company-1' },
      sessionId: session.sessionId,
      expectedSequence: 0,
      language: 'bn-BD',
    })

    await POST(request({ action: 'heartbeat', sessionId: session.sessionId, sequence: 1 }))
    expect(deps.heartbeatDigitalHumanTurn).toHaveBeenCalledWith({
      actor: { userId: 'user-1', companyId: 'company-1' }, sessionId: session.sessionId, sequence: 1,
    })

    await POST(request({ action: 'recover', sessionId: session.sessionId, sequence: 1 }))
    expect(deps.recoverDigitalHumanTurn).toHaveBeenCalledWith({
      actor: { userId: 'user-1', companyId: 'company-1' }, sessionId: session.sessionId, sequence: 1,
    })
  })

  it('accepts mixed Bangla-English as a durable session language', async () => {
    const started = await POST(request({
      action: 'start', sessionId: session.sessionId, expectedSequence: 0, language: 'bn-en',
    }))
    expect(started.status).toBe(200)
    expect(deps.startDigitalHumanTurn).toHaveBeenCalledWith(expect.objectContaining({ language: 'bn-en' }))
  })

  it('requires a completed TTS job identifier for completion and exposes safe lifecycle errors', async () => {
    const completed = await POST(request({
      action: 'complete', sessionId: session.sessionId, sequence: 1, ttsJobId: 'tts-1',
    }))
    expect(completed.status).toBe(200)
    expect(deps.finishDigitalHumanTurn).toHaveBeenCalledWith({
      actor: { userId: 'user-1', companyId: 'company-1' },
      sessionId: session.sessionId, sequence: 1, state: 'completed', ttsJobId: 'tts-1',
    })

    deps.recoverDigitalHumanTurn.mockRejectedValueOnce(new deps.DigitalHumanSessionError(409, 'TURN_STILL_ACTIVE', 'not stale'))
    const recovery = await POST(request({ action: 'recover', sessionId: session.sessionId, sequence: 1 }))
    expect(recovery.status).toBe(409)
    expect(await recovery.json()).toMatchObject({ code: 'TURN_STILL_ACTIVE' })
  })

  it('opens the authenticated session through GET without accepting a caller-supplied owner', async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(deps.openDigitalHumanSession).toHaveBeenCalledWith({ userId: 'user-1', companyId: 'company-1' })
  })
})
