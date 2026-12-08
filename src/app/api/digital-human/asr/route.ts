import { NextRequest, NextResponse } from 'next/server'
import { requireCompanyAuth } from '@/lib/api-auth'
import { getStorage } from '@/lib/storage'
import { checkRateLimit } from '@/lib/api/rate-limit'
import { runAsrJob } from '@/lib/voice/asr-service'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_AUDIO_BYTES = 15 * 1024 * 1024
const SUPPORTED_LANGUAGES = new Set(['bn-BD', 'en-US', 'bn-en'])
const SUPPORTED_AUDIO_TYPES = new Set([
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/mp3',
  'audio/wav', 'audio/wave', 'audio/x-wav', 'audio/aac', 'audio/flac',
])

/**
 * Authenticated, tenant-scoped speech capture endpoint. Audio is temporarily
 * stored only so the existing ALO ASR job can read it, then deleted regardless
 * of provider success; the completed transcript remains in the existing ASR job.
 */
export async function POST(request: NextRequest) {
  let user: Awaited<ReturnType<typeof requireCompanyAuth>>
  try {
    user = await requireCompanyAuth()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized'
    return NextResponse.json({ error: message }, { status: message === 'Forbidden' ? 403 : 401 })
  }

  const limit = await checkRateLimit(`digital-human:asr:${user.companyId}:${user.userId}`, 10, { abuseSensitive: true })
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Speech recognition rate limit reached. Try again after the current window.', code: 'RATE_LIMITED' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil((limit.resetAt - Date.now()) / 1000)) } },
    )
  }

  const contentLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_AUDIO_BYTES + 64 * 1024) {
    return NextResponse.json({ error: 'Recording request exceeds the upload limit.' }, { status: 413 })
  }

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Expected multipart/form-data containing an audio file.' }, { status: 400 })
  }
  const file = form.get('file')
  // Avoid instanceof across Node/DOM realms; multipart parsers may return a
  // File from a different global constructor while preserving the File shape.
  if (typeof file === 'string' || !file || typeof file.arrayBuffer !== 'function' || typeof file.name !== 'string') {
    return NextResponse.json({ error: 'An audio file is required.' }, { status: 400 })
  }
  if (!file.size) return NextResponse.json({ error: 'The captured audio is empty.' }, { status: 400 })
  if (file.size > MAX_AUDIO_BYTES) return NextResponse.json({ error: 'Recording exceeds the 15 MiB limit.' }, { status: 413 })
  const mimeType = file.type.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (!SUPPORTED_AUDIO_TYPES.has(mimeType)) {
    return NextResponse.json({ error: `Unsupported recording media type: ${mimeType || 'missing'}.` }, { status: 415 })
  }
  const language = form.get('language')
  if (typeof language !== 'string' || !SUPPORTED_LANGUAGES.has(language)) {
    return NextResponse.json({ error: 'Language must be bn-BD, en-US, or bn-en (mixed Bangla-English).' }, { status: 400 })
  }

  let storage
  let temporaryKey: string | undefined
  try {
    storage = getStorage()
    const uploaded = await storage.upload(Buffer.from(await file.arrayBuffer()), `capture.${mimeType === 'audio/ogg' ? 'ogg' : mimeType === 'audio/mp4' ? 'm4a' : mimeType === 'audio/wav' || mimeType === 'audio/x-wav' ? 'wav' : mimeType === 'audio/mpeg' || mimeType === 'audio/mp3' ? 'mp3' : 'webm'}`, {
      folder: 'digital-human-transient',
      companyId: user.companyId,
      uploadedBy: user.userId,
      mimeType,
    })
    temporaryKey = uploaded.id

    const result = await runAsrJob({
      companyId: user.companyId,
      audioStorageKey: uploaded.id,
      language,
      enableDiarization: false,
      enableTimestamps: true,
    })
    if (result.status !== 'completed' || !result.transcript?.trim()) {
      const providerUnavailable = result.error === 'no_speech_provider_configured'
      return NextResponse.json({
        error: providerUnavailable
          ? 'No speech recognition provider is configured.'
          : 'The configured speech recognition provider could not complete this request.',
        code: providerUnavailable ? 'SPEECH_PROVIDER_UNAVAILABLE' : 'ASR_FAILED',
        jobId: result.jobId,
      }, { status: providerUnavailable ? 503 : 502 })
    }
    return NextResponse.json({
      data: {
        jobId: result.jobId,
        transcript: result.transcript,
        language: result.language,
        confidence: result.confidence ?? null,
        segments: result.segments,
        provider: result.provider,
      },
    })
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Configuration required')) {
      return NextResponse.json({ error: error.message, code: 'SPEECH_STORAGE_UNAVAILABLE' }, { status: 503 })
    }
    console.error('[digital-human/asr] request failed (details suppressed)')
    return NextResponse.json({ error: 'Speech recognition request failed.', code: 'ASR_FAILED' }, { status: 502 })
  } finally {
    if (storage && temporaryKey) {
      await storage.delete(temporaryKey).catch(() => {
        // Never retain raw user audio silently if cleanup fails; emit a content-free alert.
        console.error('[digital-human/asr] transient audio cleanup failed')
      })
    }
  }
}
