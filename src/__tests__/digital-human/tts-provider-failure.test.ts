import { beforeEach, describe, expect, it, vi } from 'vitest'

const fakes = vi.hoisted(() => ({
  findPronunciation: vi.fn(),
  createJob: vi.fn(),
  updateJob: vi.fn(),
  uploadAudio: vi.fn(),
  meterUsage: vi.fn(),
  ensureSpeechEngines: vi.fn(),
  synthesize: vi.fn(),
  resolveTtsEngine: vi.fn(),
  engineSupportsLanguage: vi.fn(),
  SpeechEngineUnavailableError: class SpeechEngineUnavailableError extends Error {
    constructor(engine: string, message: string) { super(message); this.name = 'SpeechEngineUnavailableError'; this.engine = engine }
    engine: string
  },
}))

vi.mock('@/lib/db', () => ({ db: {
  pronunciationEntry: { findMany: fakes.findPronunciation },
  ttsJob: { create: fakes.createJob, update: fakes.updateJob },
} }))
vi.mock('@/lib/storage', () => ({ getStorage: () => ({ upload: fakes.uploadAudio }) }))
vi.mock('@/lib/voice/speech-bootstrap', () => ({ ensureSpeechEngines: fakes.ensureSpeechEngines }))
vi.mock('@/lib/voice/speech', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/voice/speech')>(),
  SpeechEngineUnavailableError: fakes.SpeechEngineUnavailableError,
  engineSupportsLanguage: fakes.engineSupportsLanguage,
  resolveTtsEngine: fakes.resolveTtsEngine,
}))
vi.mock('@/lib/voice/metering', () => ({ meterTtsUsage: fakes.meterUsage }))

import { runTtsJob } from '@/lib/voice/tts-service'
import { buildWavHeader } from '@/lib/voice/audio-concat'

function pcmWav(durationMs = 100) {
  const format = { audioFormat: 1, channels: 1, sampleRate: 8000, bitsPerSample: 16 }
  const pcm = Buffer.alloc(Math.round(8000 * durationMs / 1000) * 2)
  return Buffer.concat([buildWavHeader(format, pcm.length), pcm])
}

const testEngine = {
  info: { id: 'test-http-tts', label: 'test', available: true, local: true, languages: ['bn-BD', 'en-US'], capabilities: ['tts'] },
  synthesize: fakes.synthesize,
}

describe('Digital Human reuse of the existing TTS provider service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fakes.findPronunciation.mockResolvedValue([])
    fakes.createJob.mockResolvedValue({ id: 'tts-job-1' })
    fakes.updateJob.mockResolvedValue({ id: 'tts-job-1', outputKey: null, outputFormat: null, durationSeconds: 0 })
    fakes.uploadAudio.mockResolvedValue({ id: 'tenant/tts/reply.wav' })
    fakes.meterUsage.mockResolvedValue(undefined)
    fakes.ensureSpeechEngines.mockResolvedValue(undefined)
    fakes.resolveTtsEngine.mockReturnValue(testEngine)
    fakes.engineSupportsLanguage.mockReturnValue(true)
  })

  it('records an unconfigured-provider failure without calling synthesis or creating audio', async () => {
    fakes.resolveTtsEngine.mockReturnValueOnce({ ...testEngine, info: { ...testEngine.info, available: false } })
    fakes.engineSupportsLanguage.mockReturnValueOnce(false)
    const result = await runTtsJob({ companyId: 'company-1', text: 'হ্যালো', language: 'bn-BD', settings: { format: 'wav' } })

    expect(result).toMatchObject({ status: 'failed', jobId: 'tts-job-1', error: 'no_speech_provider_configured' })
    expect(result.outputKey).toBeUndefined()
    expect(fakes.createJob).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ companyId: 'company-1', language: 'bn-BD' }) }))
    expect(fakes.updateJob).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'tts-job-1' },
      data: { status: 'failed', error: 'no_speech_provider_configured', provider: 'test-http-tts' },
    }))
    expect(fakes.synthesize).not.toHaveBeenCalled()
    expect(fakes.uploadAudio).not.toHaveBeenCalled()
    expect(fakes.meterUsage).not.toHaveBeenCalled()
  })

  it('returns only complete provider-aligned timing across concatenated audio chunks', async () => {
    const synthesizeBytes = vi.fn()
      .mockResolvedValueOnce({
        bytes: Buffer.from([0xff, 0xfb, 1]), format: 'mp3', contentType: 'audio/mpeg', durationMs: 500,
        phonemeTimings: [{ phoneme: 'AA1', startMs: 0, endMs: 100 }],
      })
      .mockResolvedValueOnce({
        bytes: Buffer.from([0xff, 0xfb, 2]), format: 'mp3', contentType: 'audio/mpeg', durationMs: 400,
        phonemeTimings: [{ phoneme: 'IH', startMs: 20, endMs: 120 }],
      })
    fakes.resolveTtsEngine.mockReturnValueOnce({ ...testEngine, synthesizeBytes })
    fakes.updateJob.mockResolvedValueOnce({ id: 'tts-job-1', outputKey: 'tenant/tts/reply.mp3', outputFormat: 'mp3', durationSeconds: 0.9 })

    const result = await runTtsJob({ companyId: 'company-1', text: 'Hello there! How are you?', language: 'en-US', settings: { format: 'mp3' } })

    expect(result.status).toBe('completed')
    expect(result.chunks).toBe(2)
    expect(result.phonemeTimings).toEqual([
      { phoneme: 'AA1', startMs: 0, endMs: 100 },
      { phoneme: 'IH', startMs: 520, endMs: 620 },
    ])
    expect(fakes.uploadAudio).toHaveBeenCalledOnce()
  })

  it('stores the actual provider format when it differs from the requested format', async () => {
    const bytes = pcmWav(100)
    const synthesizeBytes = vi.fn().mockResolvedValue({
      bytes,
      format: 'wav',
      contentType: 'audio/wav',
      durationMs: 999,
    })
    fakes.resolveTtsEngine.mockReturnValueOnce({ ...testEngine, synthesizeBytes })
    fakes.updateJob.mockResolvedValueOnce({ id: 'tts-job-1', outputKey: 'tenant/tts/reply.wav', outputFormat: 'wav', durationSeconds: 0.1 })

    const result = await runTtsJob({ companyId: 'company-1', text: 'Hello there.', language: 'en-US', settings: { format: 'mp3' } })

    expect(result).toMatchObject({ status: 'completed', outputKey: 'tenant/tts/reply.wav', outputFormat: 'wav', durationSeconds: 0.1 })
    expect(result.notice).toMatch(/returned WAV instead of requested MP3/i)
    expect(fakes.uploadAudio).toHaveBeenCalledWith(bytes, 'tts-tts-job-1.wav', expect.objectContaining({ mimeType: 'audio/wav' }))
    expect(fakes.updateJob).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ outputFormat: 'wav', durationSeconds: 0.1 }),
    }))
  })

  it('fails closed instead of concatenating chunks whose actual formats differ', async () => {
    const synthesizeBytes = vi.fn()
      .mockResolvedValueOnce({ bytes: Buffer.from([0xff, 0xfb, 1]), format: 'mp3', contentType: 'audio/mpeg', durationMs: 500 })
      .mockResolvedValueOnce({ bytes: pcmWav(), format: 'wav', contentType: 'audio/wav', durationMs: 100 })
    fakes.resolveTtsEngine.mockReturnValueOnce({ ...testEngine, synthesizeBytes })

    const result = await runTtsJob({ companyId: 'company-1', text: 'Hello there! How are you?', language: 'en-US', settings: { format: 'mp3' } })

    expect(result.status).toBe('failed')
    expect(result.error).toMatch(/provider changed audio format between chunks/i)
    expect(fakes.uploadAudio).not.toHaveBeenCalled()
    expect(fakes.meterUsage).not.toHaveBeenCalled()
  })

  it('preserves mixed-language text instead of applying Bangla-only normalization', async () => {
    const text = 'আমার English report has 2026 rows.'
    const result = await runTtsJob({ companyId: 'company-1', text, language: 'bn-en', dryRun: true })
    expect(result.normalizedText).toBe(text)
    expect(result.error).toBe('dry_run')
    expect(fakes.synthesize).not.toHaveBeenCalled()
    expect(fakes.uploadAudio).not.toHaveBeenCalled()
  })

  it('preserves configured provider errors as failed jobs and never presents partial audio', async () => {
    fakes.synthesize.mockRejectedValueOnce(new Error('configured endpoint returned HTTP 503'))
    const result = await runTtsJob({ companyId: 'company-1', text: 'Hello there.', language: 'en-US' })

    expect(result).toMatchObject({ status: 'failed', error: 'chunk 1/1 failed: configured endpoint returned HTTP 503' })
    expect(result.outputKey).toBeUndefined()
    expect(fakes.uploadAudio).not.toHaveBeenCalled()
    expect(fakes.meterUsage).not.toHaveBeenCalled()
    expect(fakes.updateJob).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'failed', provider: 'test-http-tts' }),
    }))
  })
})
