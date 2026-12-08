/** Audio containers currently accepted by the TTS job storage/concatenation path. */
export type TtsAudioFormat = 'mp3' | 'wav'

const AUDIO_FORMAT_MIME_TYPES: Record<TtsAudioFormat, readonly string[]> = {
  mp3: ['audio/mpeg', 'audio/mp3', 'audio/x-mp3', 'audio/mpeg3', 'audio/x-mpeg-3'],
  wav: ['audio/wav', 'audio/wave', 'audio/x-wav', 'audio/vnd.wave'],
}

export function ttsAudioFormatFromContentType(contentType: string | null | undefined): TtsAudioFormat | null {
  const mimeType = contentType?.split(';', 1)[0]?.trim().toLowerCase()
  if (!mimeType) return null
  for (const format of Object.keys(AUDIO_FORMAT_MIME_TYPES) as TtsAudioFormat[]) {
    if (AUDIO_FORMAT_MIME_TYPES[format].includes(mimeType)) return format
  }
  return null
}

export function canonicalAudioContentType(format: TtsAudioFormat): 'audio/mpeg' | 'audio/wav' {
  return format === 'wav' ? 'audio/wav' : 'audio/mpeg'
}

export function audioFileExtension(format: TtsAudioFormat): TtsAudioFormat {
  return format
}
