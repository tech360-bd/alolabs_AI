import { describe, expect, it } from 'vitest'
import { AvatarEventSchema, AvatarSessionEventGate } from '@/lib/digital-human/avatar-event'

const base = { version: '1.0', sessionId: 'session-edge', emittedAtMs: 0 }
const idleCommand = (sequence: number) => ({ ...base, sequence, kind: 'command', body: { state: 'idle' } })

describe('AvatarSessionEventGate edge cases', () => {
  it('rejects unsafe session IDs and preserves state on invalid or wrong-session input', () => {
    expect(() => new AvatarSessionEventGate('https://tenant/session')).toThrow()
    const gate = new AvatarSessionEventGate(base.sessionId)
    expect(gate.accept({ ...idleCommand(1), sessionId: 'other-session' })).toEqual({ status: 'wrong_session' })
    expect(gate.accept({ ...idleCommand(1), extra: true }).status).toBe('invalid')
    expect(gate.snapshot()).toMatchObject({ lastAcceptedSequence: 0, cancelledThroughSequence: 0, closed: false })
  })

  it('does not accept fractional, unsafe, zero, negative, or non-finite sequence values', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    for (const sequence of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(gate.accept(idleCommand(sequence)).status).toBe('invalid')
    }
    expect(gate.snapshot().lastAcceptedSequence).toBe(0)
  })

  it('permits forward gaps, rejects late events, and never moves the accepted cursor backward', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    expect(gate.accept(idleCommand(10)).status).toBe('accepted')
    expect(gate.accept(idleCommand(4))).toEqual({ status: 'stale', lastAcceptedSequence: 10 })
    expect(gate.accept(idleCommand(11)).status).toBe('accepted')
  })

  it('keeps the cancellation cursor monotonic across repeated cancellation and does not cancel newer commands', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    expect(gate.accept(idleCommand(1)).status).toBe('accepted')
    expect(gate.accept(idleCommand(2)).status).toBe('accepted')
    expect(gate.accept({ ...base, sequence: 3, kind: 'cancel', cancelThroughSequence: 2 }).status).toBe('accepted')
    expect(gate.accept({ ...base, sequence: 4, kind: 'cancel', cancelThroughSequence: 1 }).status).toBe('accepted')
    expect(gate.snapshot().cancelledThroughSequence).toBe(2)
    expect(gate.isCancelled(1)).toBe(true)
    expect(gate.isCancelled(2)).toBe(true)
    expect(gate.isCancelled(3)).toBe(false)
    expect(gate.accept(idleCommand(5)).status).toBe('accepted')
    expect(gate.isCancelled(5)).toBe(false)
  })

  it('rejects malformed cancellations without consuming sequence and treats duplicate cancellation as stale', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    expect(gate.accept({ ...base, sequence: 1, kind: 'cancel', cancelThroughSequence: 1 }).status).toBe('invalid')
    expect(gate.snapshot().lastAcceptedSequence).toBe(0)
    expect(gate.accept({ ...base, sequence: 1, kind: 'cancel', cancelThroughSequence: 0 }).status).toBe('accepted')
    expect(gate.accept({ ...base, sequence: 1, kind: 'cancel', cancelThroughSequence: 0 }).status).toBe('stale')
  })

  it('makes close idempotent and terminal, without mutating accepted cursor state', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    expect(gate.accept(idleCommand(1)).status).toBe('accepted')
    gate.close()
    gate.close()
    expect(gate.accept(idleCommand(2))).toEqual({ status: 'closed' })
    expect(gate.snapshot()).toMatchObject({ lastAcceptedSequence: 1, cancelledThroughSequence: 0, closed: true })
  })

  it('validates explicit event variants using the strict runtime contract', () => {
    expect(AvatarEventSchema.safeParse({ ...base, sequence: 1, kind: 'error', code: 'render_failed', message: 'failed' }).success).toBe(true)
    expect(AvatarEventSchema.safeParse({ ...base, sequence: 1, kind: 'error', code: 'arbitrary', message: 'failed' }).success).toBe(false)
  })
})
