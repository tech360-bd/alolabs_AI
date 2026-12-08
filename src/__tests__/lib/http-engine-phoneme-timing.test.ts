import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpTtsEngine } from '@/lib/voice/speech-adapters/http-engine'
import { engineSupportsLanguage } from '@/lib/voice/speech'

function engine() {
  return new HttpTtsEngine({
    id: 'http-tts-openai',
    label: 'test provider',
    contract: 'openai',
    baseUrl: 'http://127.0.0.1:9999/v1',
    languages: ['bn-BD', 'en-US', 'bn-en'],
    local: true,
  })
}

function wavHeaderOnly() {
  const bytes = Buffer.alloc(12)
  bytes.write('RIFF', 0, 'ascii')
  bytes.write('WAVE', 8, 'ascii')
  return bytes
}

afterEach(() => vi.unstubAllGlobals())

describe('HTTP TTS provider alignment metadata', () => {
  it('returns validated provider phoneme timings and duration beside real audio bytes', async () => {
    const timings = [
      { phoneme: 'AA1', startMs: 0, endMs: 90, weight: 0.8 },
      { phoneme: 'P', startMs: 90, endMs: 140 },
    ]
    const fetchMock = vi.fn().mockResolvedValue(new Response(wavHeaderOnly(), {
      status: 200,
      headers: {
        'content-type': 'audio/wav',
        'x-alo-audio-duration-ms': '160',
        'x-alo-phoneme-timings': JSON.stringify(timings),
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await engine().synthesizeBytes({ text: 'হ্যালো, hello', language: 'bn-en', settings: { format: 'wav' } })
    expect(result.bytes).toEqual(wavHeaderOnly())
    expect(result.contentType).toBe('audio/wav')
    expect(result.durationMs).toBe(160)
    expect(result.phonemeTimings).toEqual(timings)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('reports the actual MP3 format and omits duration when the provider gives no duration header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(Buffer.from([0xff, 0xfb, 0x90, 0x00]), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await engine().synthesizeBytes({ text: 'hello', language: 'en-US', settings: { format: 'wav' } })

    expect(result.format).toBe('mp3')
    expect(result.contentType).toBe('audio/mpeg')
    expect(result.durationMs).toBeUndefined()
  })

  it('keeps audio usable and drops malformed or overlapping optional timing metadata', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(wavHeaderOnly(), {
      status: 200,
      headers: {
        'content-type': 'audio/wav',
        'x-alo-audio-duration-ms': '160',
        'x-alo-phoneme-timings': JSON.stringify([
          { phoneme: 'AA', startMs: 0, endMs: 100 },
          { phoneme: 'IH', startMs: 90, endMs: 140 },
        ]),
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await engine().synthesizeBytes({ text: 'hello', language: 'en-US' })
    expect(result.bytes.byteLength).toBeGreaterThan(0)
    expect(result.phonemeTimings).toBeUndefined()
  })

  it('requires an explicit mixed-language declaration instead of accepting a Bangla-only provider', () => {
    const base = { id: 'provider', label: 'provider', available: true, local: true, capabilities: [] }
    expect(engineSupportsLanguage({ ...base, languages: ['bn-BD'] }, 'bn-en')).toBe(false)
    expect(engineSupportsLanguage({ ...base, languages: ['bn-BD', 'bn-en'] }, 'bn-en')).toBe(true)
    expect(engineSupportsLanguage({ ...base, languages: ['en-US'] }, 'en-US')).toBe(true)
  })
})
