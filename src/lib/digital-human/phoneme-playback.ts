import type { FacialAnimationAdapter, FullVisemeName } from './facial-animation-adapter'
import { parseTimedPhonemes, type TimedPhoneme } from '@/lib/voice/phoneme-timing'

/**
 * Drive authored visemes from the playable audio clock. The provider supplies
 * all phone boundaries; unsupported consonants are cleared to a neutral mouth
 * rather than borrowed from a different phoneme or left stuck on screen.
 */
export function startAudioClockPhonemeSync(input: {
  adapter: FacialAnimationAdapter
  sequence: number
  phonemeTimings: unknown
  currentTimeMs: () => number
  requestFrame?: (callback: FrameRequestCallback) => number
  cancelFrame?: (handle: number) => void
}): (() => void) | null {
  const timings = parseTimedPhonemes(input.phonemeTimings)
  const requestFrame = input.requestFrame ?? requestAnimationFrame
  const cancelFrame = input.cancelFrame ?? cancelAnimationFrame
  if (!timings || !Number.isSafeInteger(input.sequence) || input.sequence <= 0 || input.adapter.capabilities.visemes.length === 0) return null

  let stopped = false
  let frameHandle: number | null = null
  let cursor = 0
  let activeIndex = -1
  const supportedVisemes = input.adapter.capabilities.visemes as readonly FullVisemeName[]

  const clearMouth = (atMs: number) => {
    if (supportedVisemes.length === 0) return
    const visemes = Object.fromEntries(supportedVisemes.map((name) => [name, 0])) as Partial<Record<FullVisemeName, number>>
    input.adapter.applyFrame({
      sequence: input.sequence,
      atMs,
      transitionMs: 35,
      visemes,
    }, input.sequence)
  }

  const tick: FrameRequestCallback = () => {
    frameHandle = null
    if (stopped) return
    const nowMs = Math.max(0, Math.min(600_000, Math.floor(input.currentTimeMs())))
    let nextActiveIndex = activeIndex >= 0 && nowMs < timings[activeIndex].endMs ? activeIndex : -1

    while (cursor < timings.length && timings[cursor].startMs <= nowMs) {
      const index = cursor
      cursor += 1
      nextActiveIndex = timings[index].endMs > nowMs ? index : -1
    }

    if (nextActiveIndex !== activeIndex) {
      if (nextActiveIndex >= 0) {
        const timing = timings[nextActiveIndex]
        const durationMs = timing.endMs - timing.startMs
        const result = input.adapter.applyPhoneme({
          sequence: input.sequence,
          atMs: timing.startMs,
          phoneme: timing.phoneme,
          weight: timing.weight ?? 1,
          transitionMs: Math.min(50, Math.floor(durationMs / 2)),
        }, input.sequence)
        if (!result.applied) clearMouth(timing.startMs)
      } else if (activeIndex >= 0) {
        clearMouth(timings[activeIndex].endMs)
      } else if (cursor > 0) {
        // The clock may have skipped over one or more short phone intervals.
        clearMouth(timings[cursor - 1].endMs)
      }
      activeIndex = nextActiveIndex
    }

    frameHandle = requestFrame(tick)
  }

  frameHandle = requestFrame(tick)
  return () => {
    if (stopped) return
    stopped = true
    if (frameHandle !== null) cancelFrame(frameHandle)
    frameHandle = null
  }
}

export type { TimedPhoneme }
