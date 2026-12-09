import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireCompanyAuth } from '@/lib/api-auth'
import { checkRateLimit } from '@/lib/api/rate-limit'
import {
  DigitalHumanSessionError,
  finishDigitalHumanTurn,
  heartbeatDigitalHumanTurn,
  openDigitalHumanSession,
  recoverDigitalHumanTurn,
  startDigitalHumanTurn,
} from '@/lib/digital-human/session-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const SessionIdSchema = z.string().min(1).max(128).regex(/^dh_session_[a-f0-9]{64}$/)
const SequenceSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const PositiveSequenceSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), language: z.enum(['bn-BD', 'en-US', 'bn-en']).optional() }).strict(),
  z.object({
    action: z.literal('start'),
    sessionId: SessionIdSchema,
    expectedSequence: SequenceSchema,
    language: z.enum(['bn-BD', 'en-US', 'bn-en']),
  }).strict(),
  z.object({ action: z.literal('cancel'), sessionId: SessionIdSchema, sequence: PositiveSequenceSchema }).strict(),
  z.object({ action: z.literal('heartbeat'), sessionId: SessionIdSchema, sequence: PositiveSequenceSchema }).strict(),
  z.object({ action: z.literal('recover'), sessionId: SessionIdSchema, sequence: PositiveSequenceSchema }).strict(),
  z.object({
    action: z.literal('fail'),
    sessionId: SessionIdSchema,
    sequence: PositiveSequenceSchema,
    code: z.enum(['asr_unavailable', 'asr_failed', 'ai_unavailable', 'tts_unavailable', 'tts_failed', 'audio_unavailable', 'recorder_failed']),
  }).strict(),
  z.object({
    action: z.literal('complete'),
    sessionId: SessionIdSchema,
    sequence: PositiveSequenceSchema,
    ttsJobId: z.string().min(1).max(128),
  }).strict(),
])

function authFailure(error: unknown): NextResponse {
  const message = error instanceof Error ? error.message : 'Unauthorized'
  if (/forbidden/i.test(message)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
}

function sessionFailure(error: unknown): NextResponse {
  if (error instanceof DigitalHumanSessionError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
  }
  // Do not serialize database/provider internals or credentials to the browser.
  console.error('[digital-human/session] lifecycle operation failed')
  return NextResponse.json({ error: 'Digital Human session operation failed.', code: 'SESSION_OPERATION_FAILED' }, { status: 500 })
}

export async function POST(request: NextRequest) {
  let actor: Awaited<ReturnType<typeof requireCompanyAuth>>
  try {
    actor = await requireCompanyAuth()
  } catch (error) {
    return authFailure(error)
  }

  const limit = await checkRateLimit(`digital-human:session:${actor.companyId}:${actor.userId}`, 120, { abuseSensitive: true })
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Digital Human session rate limit reached. Try again after the current window.', code: 'RATE_LIMITED' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil((limit.resetAt - Date.now()) / 1000)) } },
    )
  }

  let input: unknown
  try {
    input = await request.json()
  } catch {
    return NextResponse.json({ error: 'Expected a JSON session action.' }, { status: 400 })
  }
  const parsed = ActionSchema.safeParse(input)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid Digital Human session action.', issues: parsed.error.issues.map((issue) => issue.message) }, { status: 400 })
  }

  const owner = { userId: actor.userId, companyId: actor.companyId }
  try {
    switch (parsed.data.action) {
      case 'open':
        return NextResponse.json({ session: await openDigitalHumanSession(owner) })
      case 'start':
        return NextResponse.json({ session: await startDigitalHumanTurn({
          actor: owner,
          sessionId: parsed.data.sessionId,
          expectedSequence: parsed.data.expectedSequence,
          language: parsed.data.language,
        }) })
      case 'cancel':
        return NextResponse.json({ session: await finishDigitalHumanTurn({
          actor: owner, sessionId: parsed.data.sessionId, sequence: parsed.data.sequence, state: 'cancelled',
        }) })
      case 'heartbeat':
        return NextResponse.json({ session: await heartbeatDigitalHumanTurn({
          actor: owner, sessionId: parsed.data.sessionId, sequence: parsed.data.sequence,
        }) })
      case 'recover':
        return NextResponse.json({ session: await recoverDigitalHumanTurn({
          actor: owner, sessionId: parsed.data.sessionId, sequence: parsed.data.sequence,
        }) })
      case 'fail':
        return NextResponse.json({ session: await finishDigitalHumanTurn({
          actor: owner,
          sessionId: parsed.data.sessionId,
          sequence: parsed.data.sequence,
          state: 'failed',
          failureCode: parsed.data.code,
        }) })
      case 'complete':
        return NextResponse.json({ session: await finishDigitalHumanTurn({
          actor: owner,
          sessionId: parsed.data.sessionId,
          sequence: parsed.data.sequence,
          state: 'completed',
          ttsJobId: parsed.data.ttsJobId,
        }) })
    }
  } catch (error) {
    return sessionFailure(error)
  }
}

export async function GET() {
  let actor: Awaited<ReturnType<typeof requireCompanyAuth>>
  try {
    actor = await requireCompanyAuth()
  } catch (error) {
    return authFailure(error)
  }
  try {
    const session = await openDigitalHumanSession({ userId: actor.userId, companyId: actor.companyId })
    return NextResponse.json({ session })
  } catch (error) {
    return sessionFailure(error)
  }
}
