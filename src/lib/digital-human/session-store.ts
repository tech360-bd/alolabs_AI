import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'

export const DIGITAL_HUMAN_SESSION_KIND = 'digital-human-session-v1'
export const DIGITAL_HUMAN_TURN_MARKER = 'Digital Human session turn ledger'
export const DIGITAL_HUMAN_EVENT_MARKER = 'Digital Human session lifecycle event'
export const DIGITAL_HUMAN_RECOVERY_AFTER_MS = 90_000

export type DigitalHumanLanguage = 'bn-BD' | 'en-US' | 'bn-en'
export type DigitalHumanTurnState = 'capturing' | 'processing' | 'awaiting_tts' | 'completed' | 'failed' | 'cancelled' | 'recovered'
export type DigitalHumanTerminalState = Extract<DigitalHumanTurnState, 'completed' | 'failed' | 'cancelled' | 'recovered'>
export type DigitalHumanFailureCode =
  | 'asr_unavailable'
  | 'asr_failed'
  | 'ai_unavailable'
  | 'tts_unavailable'
  | 'tts_failed'
  | 'audio_unavailable'
  | 'recorder_failed'

const FAILURE_CODES = new Set<DigitalHumanFailureCode>([
  'asr_unavailable', 'asr_failed', 'ai_unavailable', 'tts_unavailable',
  'tts_failed', 'audio_unavailable', 'recorder_failed',
])

export class DigitalHumanSessionError extends Error {
  readonly status: 400 | 404 | 409 | 500
  readonly code: string

  constructor(status: 400 | 404 | 409 | 500, code: string, message: string) {
    super(message)
    this.name = 'DigitalHumanSessionError'
    this.status = status
    this.code = code
  }
}

export interface DigitalHumanActor {
  userId: string
  companyId: string
}

export interface DigitalHumanSessionSnapshot {
  sessionId: string
  sequence: number
  status: 'ready' | DigitalHumanTurnState
  language?: DigitalHumanLanguage
  failureCode?: DigitalHumanFailureCode
}

interface TurnLedger {
  kind: typeof DIGITAL_HUMAN_SESSION_KIND
  sequence: number
  language: DigitalHumanLanguage
  state: DigitalHumanTurnState
  updatedAt: string
  failureCode?: DigitalHumanFailureCode
  ttsJobId?: string
}

interface SessionRow {
  id: string
  userId: string
  companyId: string
  status: string
}

interface MessageRow {
  id: string
  metadata: string
}

type DbTransaction = Prisma.TransactionClient

type LedgerAction = 'turn_started' | 'turn_processing' | 'ai_completed' | 'turn_completed' | 'turn_failed' | 'turn_cancelled' | 'turn_recovered'

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** One deterministic, private Digital Human conversation per user and tenant. */
export function digitalHumanSessionId(actor: DigitalHumanActor): string {
  return `dh_session_${digest(`${actor.companyId}\u0000${actor.userId}`)}`
}

export function digitalHumanTurnLedgerId(sessionId: string, sequence: number): string {
  return `dh_turn_${digest(`${sessionId}\u0000${sequence}\u0000ledger`)}`
}

export function digitalHumanTurnEventId(sessionId: string, sequence: number, event: LedgerAction): string {
  return `dh_evt_${digest(`${sessionId}\u0000${sequence}\u0000${event}`)}`
}

export function isDigitalHumanSessionMetadata(metadata: string | null | undefined): boolean {
  if (!metadata) return false
  try {
    const parsed = JSON.parse(metadata) as { kind?: unknown }
    return parsed.kind === DIGITAL_HUMAN_SESSION_KIND
  } catch {
    return false
  }
}

function parseLedger(row: MessageRow | null, sequence: number): TurnLedger | null {
  if (!row) return null
  try {
    const parsed = JSON.parse(row.metadata) as Partial<TurnLedger>
    if (parsed.kind !== DIGITAL_HUMAN_SESSION_KIND || parsed.sequence !== sequence ||
      !['bn-BD', 'en-US', 'bn-en'].includes(String(parsed.language)) ||
      !['capturing', 'processing', 'awaiting_tts', 'completed', 'failed', 'cancelled', 'recovered'].includes(String(parsed.state)) ||
      typeof parsed.updatedAt !== 'string' || !Number.isFinite(Date.parse(parsed.updatedAt)) ||
      (parsed.failureCode !== undefined && !FAILURE_CODES.has(parsed.failureCode as DigitalHumanFailureCode)) ||
      (parsed.ttsJobId !== undefined && (typeof parsed.ttsJobId !== 'string' || parsed.ttsJobId.length < 1 || parsed.ttsJobId.length > 128)) ||
      (parsed.state === 'failed' && parsed.failureCode === undefined) ||
      (parsed.state === 'completed' && parsed.ttsJobId === undefined)) {
      throw new Error('invalid ledger')
    }
    return parsed as TurnLedger
  } catch {
    throw new DigitalHumanSessionError(500, 'SESSION_LEDGER_CORRUPT', 'Digital Human session state could not be read safely.')
  }
}

function statusOf(ledger: TurnLedger | null): DigitalHumanSessionSnapshot['status'] {
  return ledger?.state ?? 'ready'
}

function isTerminal(state: DigitalHumanTurnState): state is DigitalHumanTerminalState {
  return state === 'completed' || state === 'failed' || state === 'cancelled' || state === 'recovered'
}

function isUniqueConflict(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'P2002')
}

function isRetryableTransactionConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false
  const code = (error as { code?: unknown }).code
  return code === 'P2002' || code === 'P2034' || code === 'SQLITE_BUSY' || code === 'SQLITE_BUSY_SNAPSHOT'
}

async function findOwnedSession(tx: DbTransaction, actor: DigitalHumanActor, sessionId: string): Promise<SessionRow> {
  if (sessionId !== digitalHumanSessionId(actor)) {
    throw new DigitalHumanSessionError(404, 'SESSION_NOT_FOUND', 'Digital Human session not found.')
  }
  const session = await tx.conversation.findUnique({
    where: { id: sessionId },
    select: { id: true, userId: true, companyId: true, status: true },
  })
  if (!session || session.userId !== actor.userId || session.companyId !== actor.companyId) {
    throw new DigitalHumanSessionError(404, 'SESSION_NOT_FOUND', 'Digital Human session not found.')
  }
  return session
}

async function readCurrentLedger(tx: DbTransaction, sessionId: string): Promise<{ sequence: number; row: MessageRow | null; ledger: TurnLedger | null }> {
  const sequence = await tx.conversationMessage.count({
    where: { conversationId: sessionId, role: 'orchestrator', content: DIGITAL_HUMAN_TURN_MARKER },
  })
  if (!Number.isSafeInteger(sequence) || sequence < 0) {
    throw new DigitalHumanSessionError(500, 'SESSION_SEQUENCE_INVALID', 'Digital Human session sequence is invalid.')
  }
  if (sequence === 0) return { sequence: 0, row: null, ledger: null }
  const row = await tx.conversationMessage.findUnique({
    where: { id: digitalHumanTurnLedgerId(sessionId, sequence) },
    select: { id: true, metadata: true },
  })
  const ledger = parseLedger(row, sequence)
  if (!ledger) throw new DigitalHumanSessionError(500, 'SESSION_LEDGER_CORRUPT', 'Digital Human session sequence has no matching state record.')
  return { sequence, row, ledger }
}

async function createLifecycleEvent(
  tx: DbTransaction,
  params: { sessionId: string; sequence: number; language: DigitalHumanLanguage; state: DigitalHumanTurnState; event: LedgerAction; failureCode?: DigitalHumanFailureCode; ttsJobId?: string },
): Promise<void> {
  await tx.conversationMessage.create({
    data: {
      id: digitalHumanTurnEventId(params.sessionId, params.sequence, params.event),
      conversationId: params.sessionId,
      role: 'orchestrator',
      content: DIGITAL_HUMAN_EVENT_MARKER,
      metadata: JSON.stringify({
        kind: DIGITAL_HUMAN_SESSION_KIND,
        event: params.event,
        sequence: params.sequence,
        language: params.language,
        state: params.state,
        ...(params.failureCode ? { failureCode: params.failureCode } : {}),
        ...(params.ttsJobId ? { ttsJobId: params.ttsJobId } : {}),
        at: new Date().toISOString(),
      }),
    },
  })
}

function snapshot(sessionId: string, sequence: number, ledger: TurnLedger | null): DigitalHumanSessionSnapshot {
  return {
    sessionId,
    sequence,
    status: statusOf(ledger),
    ...(ledger ? { language: ledger.language } : {}),
    ...(ledger?.failureCode ? { failureCode: ledger.failureCode } : {}),
  }
}

async function readSnapshot(client: DbTransaction | typeof db, actor: DigitalHumanActor, sessionId: string): Promise<DigitalHumanSessionSnapshot> {
  if (sessionId !== digitalHumanSessionId(actor)) {
    throw new DigitalHumanSessionError(404, 'SESSION_NOT_FOUND', 'Digital Human session not found.')
  }
  const session = await client.conversation.findUnique({
    where: { id: sessionId },
    select: { id: true, userId: true, companyId: true },
  })
  if (!session || session.userId !== actor.userId || session.companyId !== actor.companyId) {
    throw new DigitalHumanSessionError(404, 'SESSION_NOT_FOUND', 'Digital Human session not found.')
  }
  const current = await readCurrentLedger(client as DbTransaction, sessionId)
  return snapshot(sessionId, current.sequence, current.ledger)
}

export async function openDigitalHumanSession(actor: DigitalHumanActor): Promise<DigitalHumanSessionSnapshot> {
  const sessionId = digitalHumanSessionId(actor)
  let session = await db.conversation.findUnique({
    where: { id: sessionId },
    select: { id: true, userId: true, companyId: true, status: true },
  })
  if (session && (session.userId !== actor.userId || session.companyId !== actor.companyId)) {
    throw new DigitalHumanSessionError(404, 'SESSION_NOT_FOUND', 'Digital Human session not found.')
  }
  if (!session) {
    try {
      session = await db.conversation.create({
        data: { id: sessionId, userId: actor.userId, companyId: actor.companyId, title: 'Digital Human · Session', status: 'active' },
        select: { id: true, userId: true, companyId: true, status: true },
      })
    } catch (error) {
      if (!isUniqueConflict(error)) throw error
      session = await db.conversation.findUnique({
        where: { id: sessionId },
        select: { id: true, userId: true, companyId: true, status: true },
      })
    }
  }
  if (!session || session.userId !== actor.userId || session.companyId !== actor.companyId) {
    throw new DigitalHumanSessionError(404, 'SESSION_NOT_FOUND', 'Digital Human session not found.')
  }
  if (session.status !== 'active') {
    await db.conversation.update({ where: { id: sessionId }, data: { status: 'active', updatedAt: new Date() } })
  }
  return readSnapshot(db as unknown as DbTransaction, actor, sessionId)
}

export async function readDigitalHumanSession(actor: DigitalHumanActor, sessionId: string): Promise<DigitalHumanSessionSnapshot> {
  return readSnapshot(db as unknown as DbTransaction, actor, sessionId)
}

export async function startDigitalHumanTurn(params: {
  actor: DigitalHumanActor
  sessionId: string
  expectedSequence: number
  language: DigitalHumanLanguage
}): Promise<DigitalHumanSessionSnapshot> {
  try {
    return await db.$transaction(async (tx) => {
      const session = await findOwnedSession(tx, params.actor, params.sessionId)
      if (session.status !== 'active') throw new DigitalHumanSessionError(409, 'SESSION_CLOSED', 'Digital Human session is not active.')
      const current = await readCurrentLedger(tx, params.sessionId)
      if (current.sequence !== params.expectedSequence) {
        throw new DigitalHumanSessionError(409, 'STALE_SEQUENCE', `Session sequence is ${current.sequence}; refresh before starting another turn.`)
      }
      if (current.ledger && !isTerminal(current.ledger.state)) {
        throw new DigitalHumanSessionError(409, 'TURN_IN_PROGRESS', 'The previous Digital Human turn must complete, fail, or be cancelled first.')
      }
      if (current.sequence >= Number.MAX_SAFE_INTEGER) {
        throw new DigitalHumanSessionError(409, 'SEQUENCE_EXHAUSTED', 'Digital Human session sequence is exhausted.')
      }
      const sequence = current.sequence + 1
      const now = new Date().toISOString()
      const ledger: TurnLedger = { kind: DIGITAL_HUMAN_SESSION_KIND, sequence, language: params.language, state: 'capturing', updatedAt: now }
      await tx.conversationMessage.create({
        data: {
          id: digitalHumanTurnLedgerId(params.sessionId, sequence),
          conversationId: params.sessionId,
          role: 'orchestrator',
          content: DIGITAL_HUMAN_TURN_MARKER,
          metadata: JSON.stringify(ledger),
        },
      })
      await createLifecycleEvent(tx, { sessionId: params.sessionId, sequence, language: params.language, state: 'capturing', event: 'turn_started' })
      await tx.conversation.update({ where: { id: params.sessionId }, data: { updatedAt: new Date() } })
      return snapshot(params.sessionId, sequence, ledger)
    })
  } catch (error) {
    if (error instanceof DigitalHumanSessionError) throw error
    if (isRetryableTransactionConflict(error)) {
      throw new DigitalHumanSessionError(409, 'SEQUENCE_CONFLICT', 'Another request changed this Digital Human session. Refresh its sequence and retry.')
    }
    throw error
  }
}

async function latestLedgerForTurn(tx: DbTransaction, actor: DigitalHumanActor, sessionId: string, sequence: number): Promise<{ row: MessageRow; ledger: TurnLedger }> {
  await findOwnedSession(tx, actor, sessionId)
  const current = await readCurrentLedger(tx, sessionId)
  if (current.sequence !== sequence || !current.row || !current.ledger) {
    throw new DigitalHumanSessionError(409, 'STALE_SEQUENCE', 'This Digital Human turn is no longer current.')
  }
  return { row: current.row, ledger: current.ledger }
}

async function transitionTurn(params: {
  actor: DigitalHumanActor
  sessionId: string
  sequence: number
  allowedStates: DigitalHumanTurnState[]
  nextState: DigitalHumanTurnState
  event: LedgerAction
  failureCode?: DigitalHumanFailureCode
  ttsJobId?: string
  userMessage?: string
  systemMessage?: string
  requireTtsJob?: boolean
  staleAfterMs?: number
}): Promise<DigitalHumanSessionSnapshot> {
  try {
    return await db.$transaction(async (tx) => {
      const { row, ledger } = await latestLedgerForTurn(tx, params.actor, params.sessionId, params.sequence)
      if (!params.allowedStates.includes(ledger.state)) {
        if (ledger.state === params.nextState && isTerminal(ledger.state)) {
          if (params.nextState === 'completed' && ledger.ttsJobId !== params.ttsJobId) {
            throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'This Digital Human turn was completed with a different TTS job.')
          }
          if (params.nextState === 'failed' && params.failureCode && ledger.failureCode !== params.failureCode) {
            throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'This Digital Human turn was failed with a different failure code.')
          }
          return snapshot(params.sessionId, params.sequence, ledger)
        }
        throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', `Digital Human turn is ${ledger.state}; requested transition is not valid.`)
      }
      if (params.staleAfterMs !== undefined) {
        const lastActivity = Date.parse(ledger.updatedAt)
        if (!Number.isFinite(lastActivity)) {
          throw new DigitalHumanSessionError(500, 'SESSION_LEDGER_CORRUPT', 'Digital Human session activity timestamp is invalid.')
        }
        if (Date.now() - lastActivity < params.staleAfterMs) {
          throw new DigitalHumanSessionError(409, 'TURN_STILL_ACTIVE', 'The current Digital Human turn has a recent heartbeat and cannot be recovered yet.')
        }
      }
      if (params.requireTtsJob) {
        const job = params.ttsJobId ? await tx.ttsJob.findFirst({
          where: { id: params.ttsJobId, companyId: params.actor.companyId, status: 'completed', simulated: false },
          select: { id: true, outputKey: true },
        }) : null
        if (!job?.id || !job.outputKey) {
          throw new DigitalHumanSessionError(409, 'TTS_JOB_NOT_READY', 'A completed tenant-owned TTS audio job is required to complete this turn.')
        }
      }
      const nextLedger: TurnLedger = {
        ...ledger,
        state: params.nextState,
        updatedAt: new Date().toISOString(),
        ...(params.failureCode ? { failureCode: params.failureCode } : {}),
        ...(params.ttsJobId ? { ttsJobId: params.ttsJobId } : {}),
      }
      const changed = await tx.conversationMessage.updateMany({
        where: { id: row.id, metadata: row.metadata },
        data: { metadata: JSON.stringify(nextLedger) },
      })
      if (changed.count !== 1) throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'Another request changed this Digital Human turn.')
      await createLifecycleEvent(tx, {
        sessionId: params.sessionId,
        sequence: params.sequence,
        language: ledger.language,
        state: params.nextState,
        event: params.event,
        ...(params.failureCode ? { failureCode: params.failureCode } : {}),
        ...(params.ttsJobId ? { ttsJobId: params.ttsJobId } : {}),
      })
      if (params.userMessage) {
        await tx.conversationMessage.create({
          data: {
            conversationId: params.sessionId,
            role: 'user',
            content: params.userMessage,
            metadata: JSON.stringify({ channel: 'digital-human', language: ledger.language, sequence: params.sequence }),
          },
        })
      }
      if (params.systemMessage) {
        await tx.conversationMessage.create({
          data: {
            conversationId: params.sessionId,
            role: 'system',
            content: params.systemMessage.slice(0, 1000),
            metadata: JSON.stringify({ status: 'failed', code: params.failureCode ?? 'DIGITAL_HUMAN_FAILED', sequence: params.sequence }),
          },
        })
      }
      await tx.conversation.update({ where: { id: params.sessionId }, data: { updatedAt: new Date() } })
      return snapshot(params.sessionId, params.sequence, nextLedger)
    })
  } catch (error) {
    if (error instanceof DigitalHumanSessionError) throw error
    if (isRetryableTransactionConflict(error)) {
      throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'Another request changed this Digital Human turn.')
    }
    throw error
  }
}

export async function beginDigitalHumanAiTurn(params: {
  actor: DigitalHumanActor
  sessionId: string
  sequence: number
  message: string
}): Promise<void> {
  await transitionTurn({
    ...params,
    allowedStates: ['capturing'],
    nextState: 'processing',
    event: 'turn_processing',
    userMessage: params.message,
  })
}

/** Keep a live browser-owned turn from being mistaken for a crashed turn. */
export async function heartbeatDigitalHumanTurn(params: {
  actor: DigitalHumanActor
  sessionId: string
  sequence: number
}): Promise<DigitalHumanSessionSnapshot> {
  try {
    return await db.$transaction(async (tx) => {
      const { row, ledger } = await latestLedgerForTurn(tx, params.actor, params.sessionId, params.sequence)
      if (isTerminal(ledger.state)) {
        throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', `Digital Human turn is already ${ledger.state}.`)
      }
      const nextLedger: TurnLedger = { ...ledger, updatedAt: new Date().toISOString() }
      const changed = await tx.conversationMessage.updateMany({
        where: { id: row.id, metadata: row.metadata },
        data: { metadata: JSON.stringify(nextLedger) },
      })
      if (changed.count !== 1) throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'Another request changed this Digital Human turn.')
      return snapshot(params.sessionId, params.sequence, nextLedger)
    })
  } catch (error) {
    if (error instanceof DigitalHumanSessionError) throw error
    if (isRetryableTransactionConflict(error)) {
      throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'Another request changed this Digital Human turn.')
    }
    throw error
  }
}

/** Recover an active turn only after its owner heartbeat has expired. */
export async function recoverDigitalHumanTurn(params: {
  actor: DigitalHumanActor
  sessionId: string
  sequence: number
}): Promise<DigitalHumanSessionSnapshot> {
  return transitionTurn({
    ...params,
    allowedStates: ['capturing', 'processing', 'awaiting_tts'],
    nextState: 'recovered',
    event: 'turn_recovered',
    staleAfterMs: DIGITAL_HUMAN_RECOVERY_AFTER_MS,
  })
}

export async function saveDigitalHumanAiReply(params: {
  actor: DigitalHumanActor
  sessionId: string
  sequence: number
  content: string
  model: string
  tokensUsed: number
  latencyMs: number
  metadata: Record<string, unknown>
}): Promise<{ id: string; createdAt: Date }> {
  return db.$transaction(async (tx) => {
    const { row, ledger } = await latestLedgerForTurn(tx, params.actor, params.sessionId, params.sequence)
    if (ledger.state !== 'processing') {
      throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', `Digital Human turn is ${ledger.state}; its AI reply cannot be committed.`)
    }
    const nextLedger: TurnLedger = { ...ledger, state: 'awaiting_tts', updatedAt: new Date().toISOString() }
    const changed = await tx.conversationMessage.updateMany({
      where: { id: row.id, metadata: row.metadata },
      data: { metadata: JSON.stringify(nextLedger) },
    })
    if (changed.count !== 1) throw new DigitalHumanSessionError(409, 'TURN_STATE_CONFLICT', 'Another request cancelled or changed this Digital Human turn.')
    await createLifecycleEvent(tx, {
      sessionId: params.sessionId,
      sequence: params.sequence,
      language: ledger.language,
      state: 'awaiting_tts',
      event: 'ai_completed',
    })
    const saved = await tx.conversationMessage.create({
      data: {
        conversationId: params.sessionId,
        role: 'agent',
        content: params.content,
        model: params.model,
        tokensUsed: params.tokensUsed,
        latencyMs: params.latencyMs,
        metadata: JSON.stringify({ ...params.metadata, channel: 'digital-human', sequence: params.sequence, language: ledger.language }),
      },
      select: { id: true, createdAt: true },
    })
    await tx.conversation.update({ where: { id: params.sessionId }, data: { updatedAt: new Date() } })
    return saved
  })
}

export async function finishDigitalHumanTurn(params: {
  actor: DigitalHumanActor
  sessionId: string
  sequence: number
  state: Exclude<DigitalHumanTerminalState, 'recovered'>
  failureCode?: DigitalHumanFailureCode
  failureMessage?: string
  ttsJobId?: string
}): Promise<DigitalHumanSessionSnapshot> {
  const allowedStates: DigitalHumanTurnState[] = params.state === 'completed'
    ? ['awaiting_tts']
    : ['capturing', 'processing', 'awaiting_tts']
  return transitionTurn({
    ...params,
    allowedStates,
    nextState: params.state,
    event: params.state === 'completed' ? 'turn_completed'
      : params.state === 'failed' ? 'turn_failed' : 'turn_cancelled',
    ...(params.state === 'completed' ? { requireTtsJob: true } : {}),
    ...(params.state === 'failed' && params.failureMessage ? { systemMessage: params.failureMessage } : {}),
  })
}
