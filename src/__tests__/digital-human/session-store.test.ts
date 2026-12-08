import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  const conversations = new Map<string, Record<string, unknown>>()
  const messages = new Map<string, Record<string, unknown>>()
  const ttsJobs = new Map<string, Record<string, unknown>>()
  let transactionTail: Promise<void> = Promise.resolve()

  const conversation = {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => conversations.get(where.id) ?? null),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const id = String(data.id)
      if (conversations.has(id)) throw Object.assign(new Error('duplicate'), { code: 'P2002' })
      const row = { ...data, createdAt: new Date(), updatedAt: new Date() }
      conversations.set(id, row)
      return row
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const existing = conversations.get(where.id)
      if (!existing) throw new Error('conversation not found')
      const row = { ...existing, ...data, updatedAt: data.updatedAt ?? new Date() }
      conversations.set(where.id, row)
      return row
    }),
  }

  const conversationMessage = {
    count: vi.fn(async ({ where }: { where: { conversationId: string; role: string; content: string } }) =>
      [...messages.values()].filter((row) => row.conversationId === where.conversationId && row.role === where.role && row.content === where.content).length),
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => messages.get(where.id) ?? null),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const id = String(data.id ?? `msg-${messages.size + 1}`)
      if (messages.has(id)) throw Object.assign(new Error('duplicate'), { code: 'P2002' })
      const row = { ...data, id, createdAt: new Date() }
      messages.set(id, row)
      return row
    }),
    updateMany: vi.fn(async ({ where, data }: { where: { id: string; metadata: string }; data: Record<string, unknown> }) => {
      const existing = messages.get(where.id)
      if (!existing || existing.metadata !== where.metadata) return { count: 0 }
      messages.set(where.id, { ...existing, ...data })
      return { count: 1 }
    }),
  }

  const ttsJob = {
    findFirst: vi.fn(async ({ where }: { where: { id: string; companyId: string; status: string; simulated: boolean } }) => {
      const row = ttsJobs.get(where.id)
      if (!row || row.companyId !== where.companyId || row.status !== where.status || row.simulated !== where.simulated) return null
      return row
    }),
  }

  const tx = { conversation, conversationMessage, ttsJob }
  const db = {
    ...tx,
    $transaction: vi.fn(async <T>(work: (client: typeof tx) => Promise<T>): Promise<T> => {
      const prior = transactionTail
      let release!: () => void
      transactionTail = new Promise<void>((resolve) => { release = resolve })
      await prior
      try {
        return await work(tx)
      } finally {
        release()
      }
    }),
  }

  return {
    db,
    conversations,
    messages,
    ttsJobs,
    reset() {
      conversations.clear()
      messages.clear()
      ttsJobs.clear()
      transactionTail = Promise.resolve()
      vi.clearAllMocks()
    },
  }
})

vi.mock('@/lib/db', () => ({ db: fake.db }))

import {
  beginDigitalHumanAiTurn,
  DIGITAL_HUMAN_RECOVERY_AFTER_MS,
  DIGITAL_HUMAN_TURN_MARKER,
  digitalHumanSessionId,
  digitalHumanTurnLedgerId,
  finishDigitalHumanTurn,
  heartbeatDigitalHumanTurn,
  openDigitalHumanSession,
  readDigitalHumanSession,
  recoverDigitalHumanTurn,
  saveDigitalHumanAiReply,
  startDigitalHumanTurn,
} from '@/lib/digital-human/session-store'

const actor = { userId: 'user-1', companyId: 'company-1' }

function ledger(sessionId: string, sequence: number) {
  const row = fake.messages.get(digitalHumanTurnLedgerId(sessionId, sequence))
  if (!row || typeof row.metadata !== 'string') throw new Error('test ledger missing')
  return JSON.parse(row.metadata) as Record<string, unknown>
}

function forceLedgerStale(sessionId: string, sequence: number, ageMs = 10 * 60_000) {
  const id = digitalHumanTurnLedgerId(sessionId, sequence)
  const row = fake.messages.get(id)
  if (!row || typeof row.metadata !== 'string') throw new Error('test ledger missing')
  const metadata = JSON.parse(row.metadata) as Record<string, unknown>
  metadata.updatedAt = new Date(Date.now() - ageMs).toISOString()
  fake.messages.set(id, { ...row, metadata: JSON.stringify(metadata) })
}

beforeEach(() => fake.reset())

describe('durable Digital Human session ownership and sequence ledger', () => {
  it('derives isolated sessions from both the authenticated tenant and user', async () => {
    const opened = await openDigitalHumanSession(actor)
    expect(opened.sessionId).toBe(digitalHumanSessionId(actor))
    expect(digitalHumanSessionId({ ...actor, companyId: 'company-2' })).not.toBe(opened.sessionId)
    expect(digitalHumanSessionId({ ...actor, userId: 'user-2' })).not.toBe(opened.sessionId)

    await expect(readDigitalHumanSession({ ...actor, companyId: 'company-2' }, opened.sessionId))
      .rejects.toMatchObject({ status: 404, code: 'SESSION_NOT_FOUND' })
    await expect(startDigitalHumanTurn({
      actor: { ...actor, userId: 'user-2' }, sessionId: opened.sessionId, expectedSequence: 0, language: 'bn-BD',
    })).rejects.toMatchObject({ status: 404, code: 'SESSION_NOT_FOUND' })
  })

  it('serializes simultaneous starts so only one caller can claim a sequence', async () => {
    const opened = await openDigitalHumanSession(actor)
    const attempts = await Promise.allSettled([
      startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'bn-BD' }),
      startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'bn-BD' }),
    ])
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1)
    expect([...fake.messages.values()].filter((row) => row.role === 'orchestrator' && row.content === DIGITAL_HUMAN_TURN_MARKER)).toHaveLength(1)
  })

  it('round-trips mixed Bangla-English through the durable session ledger', async () => {
    const opened = await openDigitalHumanSession(actor)
    const started = await startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'bn-en' })
    expect(started).toMatchObject({ sequence: 1, status: 'capturing', language: 'bn-en' })
    expect(ledger(opened.sessionId, 1).language).toBe('bn-en')
    expect(await readDigitalHumanSession(actor, opened.sessionId)).toMatchObject({ language: 'bn-en', status: 'capturing' })
  })

  it('atomically sequences capture, AI, completed tenant-owned TTS, and terminal completion', async () => {
    const opened = await openDigitalHumanSession(actor)
    const started = await startDigitalHumanTurn({
      actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'bn-BD',
    })
    expect(started).toMatchObject({ sequence: 1, status: 'capturing', language: 'bn-BD' })

    await expect(startDigitalHumanTurn({
      actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'en-US',
    })).rejects.toMatchObject({ code: 'STALE_SEQUENCE' })

    await beginDigitalHumanAiTurn({ actor, sessionId: opened.sessionId, sequence: 1, message: 'শুভ সকাল' })
    expect(ledger(opened.sessionId, 1).state).toBe('processing')
    const saved = await saveDigitalHumanAiReply({
      actor,
      sessionId: opened.sessionId,
      sequence: 1,
      content: 'শুভ সকাল! কীভাবে সাহায্য করতে পারি?',
      model: 'test-model',
      tokensUsed: 12,
      latencyMs: 25,
      metadata: { requestId: 'req-1', provider: 'test-provider' },
    })
    expect(saved.id).toBeDefined()
    expect(ledger(opened.sessionId, 1).state).toBe('awaiting_tts')

    await expect(finishDigitalHumanTurn({
      actor, sessionId: opened.sessionId, sequence: 1, state: 'completed', ttsJobId: 'missing-job',
    })).rejects.toMatchObject({ code: 'TTS_JOB_NOT_READY' })

    fake.ttsJobs.set('simulated-job', {
      id: 'simulated-job', companyId: actor.companyId, status: 'completed', simulated: true, outputKey: 'tenant/audio/fake.wav',
    })
    await expect(finishDigitalHumanTurn({
      actor, sessionId: opened.sessionId, sequence: 1, state: 'completed', ttsJobId: 'simulated-job',
    })).rejects.toMatchObject({ code: 'TTS_JOB_NOT_READY' })

    fake.ttsJobs.set('tenant-job', {
      id: 'tenant-job', companyId: actor.companyId, status: 'completed', simulated: false, outputKey: 'tenant/audio/reply.wav',
    })
    const completed = await finishDigitalHumanTurn({
      actor, sessionId: opened.sessionId, sequence: 1, state: 'completed', ttsJobId: 'tenant-job',
    })
    expect(completed).toMatchObject({ sequence: 1, status: 'completed' })
    expect(ledger(opened.sessionId, 1)).toMatchObject({ state: 'completed', ttsJobId: 'tenant-job' })
    await expect(finishDigitalHumanTurn({
      actor, sessionId: opened.sessionId, sequence: 1, state: 'completed', ttsJobId: 'other-job',
    })).rejects.toMatchObject({ code: 'TURN_STATE_CONFLICT' })

    const userMessage = [...fake.messages.values()].find((row) => row.role === 'user' && row.conversationId === opened.sessionId)
    const agentMessage = [...fake.messages.values()].find((row) => row.role === 'agent' && row.conversationId === opened.sessionId)
    expect(userMessage?.content).toBe('শুভ সকাল')
    expect(agentMessage).toMatchObject({ content: 'শুভ সকাল! কীভাবে সাহায্য করতে পারি?', model: 'test-model' })
    expect([...fake.messages.values()].filter((row) => row.role === 'orchestrator' && row.content === DIGITAL_HUMAN_TURN_MARKER)).toHaveLength(1)
  })

  it('renews live heartbeats, refuses premature recovery, then records recovery and accepts the next sequence', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-06T00:00:00.000Z'))
    try {
      const opened = await openDigitalHumanSession(actor)
      await startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'en-US' })
      await heartbeatDigitalHumanTurn({ actor, sessionId: opened.sessionId, sequence: 1 })
      expect(ledger(opened.sessionId, 1).updatedAt).toBeTruthy()

      await expect(recoverDigitalHumanTurn({ actor, sessionId: opened.sessionId, sequence: 1 }))
        .rejects.toMatchObject({ code: 'TURN_STILL_ACTIVE', status: 409 })
      forceLedgerStale(opened.sessionId, 1, DIGITAL_HUMAN_RECOVERY_AFTER_MS - 1)
      await expect(recoverDigitalHumanTurn({ actor, sessionId: opened.sessionId, sequence: 1 }))
        .rejects.toMatchObject({ code: 'TURN_STILL_ACTIVE', status: 409 })

      forceLedgerStale(opened.sessionId, 1, DIGITAL_HUMAN_RECOVERY_AFTER_MS + 1)
      const recovered = await recoverDigitalHumanTurn({ actor, sessionId: opened.sessionId, sequence: 1 })
      expect(recovered).toMatchObject({ sequence: 1, status: 'recovered' })
      expect((await recoverDigitalHumanTurn({ actor, sessionId: opened.sessionId, sequence: 1 })).status).toBe('recovered')

      const next = await startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 1, language: 'en-US' })
      expect(next).toMatchObject({ sequence: 2, status: 'capturing' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails closed rather than resetting a corrupt durable ledger', async () => {
    const opened = await openDigitalHumanSession(actor)
    await startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'bn-BD' })
    const id = digitalHumanTurnLedgerId(opened.sessionId, 1)
    const row = fake.messages.get(id)
    if (!row || typeof row.metadata !== 'string') throw new Error('test ledger missing')
    const metadata = JSON.parse(row.metadata) as Record<string, unknown>
    metadata.state = 'completed'
    fake.messages.set(id, { ...row, metadata: JSON.stringify(metadata) })
    await expect(readDigitalHumanSession(actor, opened.sessionId))
      .rejects.toMatchObject({ status: 500, code: 'SESSION_LEDGER_CORRUPT' })
  })

  it('cancels in-flight work and rejects any late AI reply for that sequence', async () => {
    const opened = await openDigitalHumanSession(actor)
    await startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'en-US' })
    await beginDigitalHumanAiTurn({ actor, sessionId: opened.sessionId, sequence: 1, message: 'Hello' })
    const cancelled = await finishDigitalHumanTurn({ actor, sessionId: opened.sessionId, sequence: 1, state: 'cancelled' })
    expect(cancelled.status).toBe('cancelled')

    await expect(saveDigitalHumanAiReply({
      actor, sessionId: opened.sessionId, sequence: 1, content: 'Late answer', model: 'test', tokensUsed: 1, latencyMs: 5, metadata: {},
    })).rejects.toMatchObject({ code: 'TURN_STATE_CONFLICT' })
    expect([...fake.messages.values()].filter((row) => row.role === 'agent')).toHaveLength(0)
  })

  it('rejects a completed TTS job from another tenant', async () => {
    const opened = await openDigitalHumanSession(actor)
    await startDigitalHumanTurn({ actor, sessionId: opened.sessionId, expectedSequence: 0, language: 'bn-BD' })
    await beginDigitalHumanAiTurn({ actor, sessionId: opened.sessionId, sequence: 1, message: 'হ্যালো' })
    await saveDigitalHumanAiReply({ actor, sessionId: opened.sessionId, sequence: 1, content: 'হ্যালো', model: 'test', tokensUsed: 1, latencyMs: 1, metadata: {} })
    fake.ttsJobs.set('foreign-job', {
      id: 'foreign-job', companyId: 'company-2', status: 'completed', simulated: false, outputKey: 'foreign/audio.wav',
    })
    await expect(finishDigitalHumanTurn({
      actor, sessionId: opened.sessionId, sequence: 1, state: 'completed', ttsJobId: 'foreign-job',
    })).rejects.toMatchObject({ code: 'TTS_JOB_NOT_READY' })

    expect(ledger(opened.sessionId, 1).state).toBe('awaiting_tts')
  })
})
