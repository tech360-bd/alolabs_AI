import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AVATAR_BODY_STATES,
  AVATAR_EMOTIONS,
  AVATAR_GESTURES,
  AVATAR_MOTION_IDS,
  AvatarEventSchema,
  AvatarSessionEventGate,
} from '@/lib/digital-human/avatar-event'
import { resolveBodyMotion } from '@/lib/digital-human/motion-catalog'

const base = {
  version: '1.0',
  sessionId: 'session-abc_123',
  sequence: 1,
  emittedAtMs: 1_765_000_000_000,
}

const fullBodyGreeting = {
  ...base,
  kind: 'command',
  speech: { language: 'bn-BD', text: 'আপনাকে স্বাগতম।', voiceId: 'local_bn_female', stream: true },
  emotion: { label: 'happy', intensity: 0.7 },
  face: { expression: 'warm_smile', gaze: 'camera', blink: true },
  body: { state: 'greeting', gesture: 'right_hand_wave', transitionMs: 300 },
  camera: { framing: 'full_body', viewport: 'portrait' },
}

describe('Digital Human avatar event contract', () => {
  it('accepts a strict full-body Bangla command and resolves an allowlisted semantic clip', () => {
    const event = AvatarEventSchema.parse(fullBodyGreeting)
    expect(event.kind).toBe('command')
    if (event.kind !== 'command' || !event.body) throw new Error('expected a body command')
    expect(resolveBodyMotion(event.body)).toEqual({
      state: 'greeting', clipId: 'wave_right', loop: false, rootMotion: false, transitionMs: 300,
    })
  })

  it('accepts all native VRM 1.0 emotion labels through the existing command contract', () => {
    for (const [sequence, label] of AVATAR_EMOTIONS.entries()) {
      const event = AvatarEventSchema.parse({
        ...base,
        sequence: sequence + 1,
        kind: 'command',
        emotion: { label, intensity: 0.75 },
      })
      expect(event.kind).toBe('command')
    }
    expect(AVATAR_EMOTIONS).toEqual(['neutral', 'happy', 'sad', 'angry', 'relaxed', 'surprised', 'confident', 'thinking', 'excited', 'caring', 'serious'])
  })

  it('accepts English speech and the built-in stand/walk/sit/turn states', () => {
    for (const [state, motionId] of [
      ['standing', 'standing_idle'], ['walking', 'walk_forward'], ['sitting', 'sitting_idle'], ['turning', 'turn_left'],
    ] as const) {
      const event = AvatarEventSchema.parse({
        ...base,
        sequence: base.sequence + state.length,
        kind: 'command',
        speech: { language: 'en-US', text: 'Hello there.', voiceId: 'english_voice' },
        body: { state, motionId },
      })
      expect(event.kind).toBe('command')
      if (event.kind === 'command' && event.body) expect(resolveBodyMotion(event.body).clipId).toBe(motionId)
    }
  })

  it('rejects events with no actionable intent, unexpected properties, or executable payloads', () => {
    expect(AvatarEventSchema.safeParse({ ...base, kind: 'command' }).success).toBe(false)
    expect(AvatarEventSchema.safeParse({ ...fullBodyGreeting, run: 'globalThis.pwned=true' }).success).toBe(false)
    expect(AvatarEventSchema.safeParse({ ...fullBodyGreeting, script: 'alert(1)' }).success).toBe(false)
  })

  it('rejects invalid body-motion combinations and conflicting gesture/clip requests', () => {
    const incompatible = {
      ...base, kind: 'command', body: { state: 'walking', motionId: 'wave_right' },
    }
    expect(AvatarEventSchema.safeParse(incompatible).success).toBe(false)

    const conflicting = {
      ...base, kind: 'command', body: { state: 'greeting', gesture: 'right_hand_wave', motionId: 'wave_left' },
    }
    expect(AvatarEventSchema.safeParse(conflicting).success).toBe(false)
    expect(() => resolveBodyMotion({ state: 'walking', motionId: 'wave_right' })).toThrow(/not allowed/)
  })

  it('keeps the JSON Schema enumerations synchronized with the runtime contract', () => {
    const schemaPath = join(process.cwd(), 'src/lib/digital-human/avatar-event.schema.json')
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
      $schema: string
      oneOf: Array<{ properties: Record<string, { enum?: string[]; const?: string; allOf?: Array<{ not?: { pattern?: string } }> }> }>
      $defs: {
        body: { properties: Record<string, { enum?: string[] }> }
        emotion: { properties: Record<string, { enum?: string[] }> }
      }
    }
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
    expect(schema.oneOf.map((event) => event.properties.kind.const).sort()).toEqual(['cancel', 'command', 'error'])
    expect(schema.oneOf.every((event) => event.properties.sessionId.allOf?.some((rule) => rule.not?.pattern === '://'))).toBe(true)
    expect(schema.$defs.body.properties.state.enum).toEqual([...AVATAR_BODY_STATES])
    expect(schema.$defs.body.properties.gesture.enum).toEqual([...AVATAR_GESTURES])
    expect(schema.$defs.body.properties.motionId.enum).toEqual([...AVATAR_MOTION_IDS])
    expect(schema.$defs.emotion.properties.label.enum).toEqual([...AVATAR_EMOTIONS])
  })
})

describe('AvatarSessionEventGate', () => {
  it('isolates sessions and rejects events addressed to another session', () => {
    const gate = new AvatarSessionEventGate('session-abc_123')
    const result = gate.accept({ ...base, sessionId: 'other-session', kind: 'command', body: { state: 'idle' } })
    expect(result.status).toBe('wrong_session')
    expect(gate.snapshot().lastAcceptedSequence).toBe(0)
  })

  it('accepts monotonic events and rejects duplicates and out-of-order events', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    const command = (sequence: number) => ({ ...base, sequence, kind: 'command', body: { state: 'idle' } })
    expect(gate.accept(command(1)).status).toBe('accepted')
    expect(gate.accept(command(1))).toEqual({ status: 'stale', lastAcceptedSequence: 1 })
    expect(gate.accept(command(0)).status).toBe('invalid')
    expect(gate.accept(command(4)).status).toBe('accepted')
    expect(gate.accept(command(3))).toEqual({ status: 'stale', lastAcceptedSequence: 4 })
  })

  it('advances a cancellation cursor so active speech/motion can be aborted without blocking a new command', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    const command = (sequence: number) => ({ ...base, sequence, kind: 'command', body: { state: 'speaking', gesture: 'hand_explanation' } })
    expect(gate.accept(command(1)).status).toBe('accepted')
    expect(gate.accept(command(2)).status).toBe('accepted')
    const result = gate.accept({ ...base, sequence: 3, kind: 'cancel', cancelThroughSequence: 2, reason: 'user interrupted' })
    expect(result.status).toBe('accepted')
    if (result.status === 'accepted') expect(result.cancelThroughSequence).toBe(2)
    expect(gate.isCancelled(1)).toBe(true)
    expect(gate.isCancelled(2)).toBe(true)
    expect(gate.isCancelled(3)).toBe(false)
    expect(gate.accept(command(4)).status).toBe('accepted')
    expect(gate.snapshot()).toMatchObject({ lastAcceptedSequence: 4, cancelledThroughSequence: 2, closed: false })
  })

  it('rejects a cancellation that claims a future sequence and closes cleanly', () => {
    const gate = new AvatarSessionEventGate(base.sessionId)
    expect(gate.accept({ ...base, kind: 'cancel', cancelThroughSequence: 2 }).status).toBe('invalid')
    gate.close()
    expect(gate.accept({ ...base, kind: 'command', body: { state: 'idle' } })).toEqual({ status: 'closed' })
  })
})
