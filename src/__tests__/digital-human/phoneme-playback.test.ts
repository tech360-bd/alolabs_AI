import { describe, expect, it, vi } from 'vitest'
import { createVrm1FacialAnimationAdapter, VRM1_VOWEL_PRESETS } from '@/lib/digital-human/facial-animation-adapter'
import { startAudioClockPhonemeSync } from '@/lib/digital-human/phoneme-playback'

function createFixture() {
  const values = new Map<string, number>()
  const adapter = createVrm1FacialAnimationAdapter({
    inventory: {
      presetExpressions: [...VRM1_VOWEL_PRESETS],
      customExpressions: [],
      hasJawBone: false,
      eyeBones: { left: false, right: false },
      lookAtType: 'none',
    },
    setExpression(name, weight) { values.set(name, weight) },
  })
  let nowMs = 0
  let nextHandle = 1
  const pending = new Map<number, FrameRequestCallback>()
  const requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const handle = nextHandle++
    pending.set(handle, callback)
    return handle
  })
  const cancelFrame = vi.fn((handle: number) => { pending.delete(handle) })
  const tick = (timeMs: number) => {
    nowMs = timeMs
    const callbacks = [...pending.values()]
    pending.clear()
    callbacks.forEach((callback) => callback(timeMs))
  }
  const advanceBlend = (deltaMs: number) => adapter.update(deltaMs)
  return { adapter, values, requestFrame, cancelFrame, pending, tick, advanceBlend, currentTimeMs: () => nowMs }
}

describe('provider-timed phoneme playback clock', () => {
  it('drives available vowels on the audio clock, clears unsupported consonants, and stops cleanly', () => {
    const fixture = createFixture()
    const stop = startAudioClockPhonemeSync({
      adapter: fixture.adapter,
      sequence: 12,
      phonemeTimings: [
        { phoneme: 'AA1', startMs: 0, endMs: 100 },
        { phoneme: 'P', startMs: 100, endMs: 160 },
        { phoneme: 'IH', startMs: 200, endMs: 300 },
      ],
      currentTimeMs: fixture.currentTimeMs,
      requestFrame: fixture.requestFrame,
      cancelFrame: fixture.cancelFrame,
    })
    expect(stop).toBeTypeOf('function')

    fixture.tick(0)
    fixture.advanceBlend(60)
    expect(fixture.values.get('aa')).toBe(1)

    fixture.tick(110)
    fixture.advanceBlend(50)
    expect([...fixture.values.values()].every((weight) => weight === 0)).toBe(true)

    fixture.tick(170)
    fixture.advanceBlend(50)
    expect([...fixture.values.values()].every((weight) => weight === 0)).toBe(true)

    fixture.tick(220)
    fixture.advanceBlend(50)
    expect(fixture.values.get('ih')).toBe(1)

    fixture.tick(320)
    fixture.advanceBlend(50)
    expect([...fixture.values.values()].every((weight) => weight === 0)).toBe(true)
    stop?.()
    expect(fixture.pending.size).toBe(0)
    expect(fixture.cancelFrame).toHaveBeenCalled()
  })

  it('rejects missing, overlapping, unordered, and out-of-range timing without starting a scheduler', () => {
    const fixture = createFixture()
    for (const phonemeTimings of [
      undefined,
      [],
      [{ phoneme: 'AA', startMs: 0, endMs: 100 }, { phoneme: 'IH', startMs: 90, endMs: 140 }],
      [{ phoneme: 'IH', startMs: 200, endMs: 240 }, { phoneme: 'AA', startMs: 0, endMs: 100 }],
      [{ phoneme: 'AA', startMs: 0, endMs: 700_000 }],
    ]) {
      expect(startAudioClockPhonemeSync({
        adapter: fixture.adapter,
        sequence: 1,
        phonemeTimings,
        currentTimeMs: fixture.currentTimeMs,
        requestFrame: fixture.requestFrame,
        cancelFrame: fixture.cancelFrame,
      })).toBeNull()
    }
    expect(fixture.requestFrame).not.toHaveBeenCalled()
  })
})
