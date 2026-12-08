export interface TimedPhoneme {
  phoneme: string
  /** Offset from the beginning of the final audio file, in milliseconds. */
  startMs: number
  endMs: number
  /** Optional provider-supplied viseme strength. Defaults to full strength. */
  weight?: number
}

export const MAX_PHONEME_ALIGNMENT_FRAMES = 20_000
export const MAX_PHONEME_ALIGNMENT_DURATION_MS = 600_000

/**
 * Validate provider-supplied phoneme alignment without inferring timestamps.
 * Invalid/empty data returns null so audio remains playable but facial sync is
 * disabled rather than fabricated. Intervals must be ordered and non-overlapping
 * because the facial adapter consumes one monotonic audio-clock frame at a time.
 */
export function parseTimedPhonemes(input: unknown): TimedPhoneme[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_PHONEME_ALIGNMENT_FRAMES) return null

  const result: TimedPhoneme[] = []
  let previousEndMs = -1
  for (const entry of input) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    const value = entry as Record<string, unknown>
    const phoneme = typeof value.phoneme === 'string' ? value.phoneme.trim() : ''
    const startMs = value.startMs
    const endMs = value.endMs
    const weight = value.weight
    if (!phoneme || phoneme.length > 16 ||
      !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
      (startMs as number) < 0 || (endMs as number) <= (startMs as number) ||
      (endMs as number) > MAX_PHONEME_ALIGNMENT_DURATION_MS ||
      (startMs as number) < previousEndMs ||
      (weight !== undefined && (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1))) {
      return null
    }
    result.push({
      phoneme,
      startMs: startMs as number,
      endMs: endMs as number,
      ...(typeof weight === 'number' ? { weight } : {}),
    })
    previousEndMs = endMs as number
  }
  return result
}
