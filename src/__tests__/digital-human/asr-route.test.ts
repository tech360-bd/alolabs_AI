import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requireCompanyAuth, checkRateLimit, upload, remove, runAsrJob } = vi.hoisted(() => ({
  requireCompanyAuth: vi.fn(),
  checkRateLimit: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  runAsrJob: vi.fn(),
}))

vi.mock('@/lib/api-auth', () => ({ requireCompanyAuth }))
vi.mock('@/lib/api/rate-limit', () => ({ checkRateLimit }))
vi.mock('@/lib/storage', () => ({ getStorage: () => ({ upload, delete: remove }) }))
vi.mock('@/lib/voice/asr-service', () => ({ runAsrJob }))

import { POST } from '@/app/api/digital-human/asr/route'

function requestWithAudio(language = 'bn-BD', mime = 'audio/webm') {
  const form = new FormData()
  form.set('language', language)
  form.set('file', new File([new Uint8Array([1, 2, 3, 4])], 'utterance.webm', { type: mime }))
  return new NextRequest('http://localhost/api/digital-human/asr', { method: 'POST', body: form })
}

describe('tenant-scoped Digital Human ASR upload route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    requireCompanyAuth.mockResolvedValue({ userId: 'user-1', companyId: 'company-1' })
    checkRateLimit.mockResolvedValue({ allowed: true, resetAt: Date.now() + 60_000 })
    upload.mockResolvedValue({ id: 'digital-human-transient/audio/capture.webm' })
    remove.mockResolvedValue(undefined)
    runAsrJob.mockResolvedValue({
      jobId: 'job-1', status: 'completed', transcript: 'হ্যালো', language: 'bn-BD', confidence: 0.94,
      segments: [{ text: 'হ্যালো', startMs: 0, endMs: 500 }], provider: 'http-asr-openai',
    })
  })

  it('scopes transcription to the authenticated tenant and removes temporary audio after success', async () => {
    const response = await POST(requestWithAudio())
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.data).toMatchObject({ transcript: 'হ্যালো', language: 'bn-BD', provider: 'http-asr-openai' })
    expect(upload).toHaveBeenCalledWith(expect.any(Buffer), 'capture.webm', expect.objectContaining({
      companyId: 'company-1', uploadedBy: 'user-1', folder: 'digital-human-transient', mimeType: 'audio/webm',
    }))
    expect(runAsrJob).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'company-1', language: 'bn-BD' }))
    expect(remove).toHaveBeenCalledWith('digital-human-transient/audio/capture.webm')
  })

  it('deletes the temporary recording and reports unavailable rather than inventing text', async () => {
    runAsrJob.mockResolvedValue({ jobId: 'job-2', status: 'failed', error: 'no_speech_provider_configured' })
    const response = await POST(requestWithAudio('en-US'))
    const body = await response.json()
    expect(response.status).toBe(503)
    expect(body.code).toBe('SPEECH_PROVIDER_UNAVAILABLE')
    expect(body.data).toBeUndefined()
    expect(remove).toHaveBeenCalledWith('digital-human-transient/audio/capture.webm')
  })

  it('rejects unauthenticated callers before rate-limit or storage work', async () => {
    requireCompanyAuth.mockRejectedValue(new Error('Unauthorized'))
    const response = await POST(requestWithAudio())
    expect(response.status).toBe(401)
    expect(checkRateLimit).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('honors company/user abuse-sensitive rate-limit denial before reading audio', async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, resetAt: Date.now() + 30_000 })
    const response = await POST(requestWithAudio())
    expect(response.status).toBe(429)
    expect(checkRateLimit).toHaveBeenCalledWith('digital-human:asr:company-1:user-1', 10, { abuseSensitive: true })
    expect(upload).not.toHaveBeenCalled()
  })

  it('passes mixed Bangla-English language selection to the tenant-scoped ASR provider', async () => {
    const response = await POST(requestWithAudio('bn-en'))
    expect(response.status).toBe(200)
    expect(runAsrJob).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'company-1', language: 'bn-en', enableTimestamps: true }))
    expect(remove).toHaveBeenCalledWith('digital-human-transient/audio/capture.webm')
  })

  it('rejects unsupported media types before temporary storage', async () => {
    const response = await POST(requestWithAudio('bn-BD', 'text/plain'))
    expect(response.status).toBe(415)
    expect(upload).not.toHaveBeenCalled()
    expect(runAsrJob).not.toHaveBeenCalled()
  })
})
