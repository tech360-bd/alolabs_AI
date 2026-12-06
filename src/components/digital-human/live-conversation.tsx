'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '@/lib/api-client'

type Language = 'bn-BD' | 'en-US'
type TurnStatus = 'idle' | 'requesting-mic' | 'recording' | 'transcribing' | 'thinking' | 'speaking' | 'error'
type ChatMessage = { role: 'user' | 'assistant'; content: string }

function responseError(status: number, body: unknown): Error {
  if (body && typeof body === 'object') {
    const error = (body as { error?: unknown }).error
    if (typeof error === 'string') return new Error(error)
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return new Error(error.message)
    const data = (body as { data?: { result?: { error?: unknown; notice?: unknown } } }).data
    if (typeof data?.result?.error === 'string') return new Error(data.result.error)
    if (typeof data?.result?.notice === 'string') return new Error(data.result.notice)
  }
  return new Error(`Request failed (HTTP ${status})`)
}

async function jsonRequest<T>(path: string, body: unknown, signal: AbortSignal): Promise<T> {
  const response = await apiFetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
  const result = await response.json().catch(() => null) as unknown
  if (!response.ok) throw responseError(response.status, result)
  return result as T
}

/**
 * Real browser-microphone → tenant-scoped upload → configured ASR → ALO AI
 * gateway → configured TTS → tenant-authorized audio playback path.
 * Providers remain honestly unavailable until the existing speech engines are
 * configured and report healthy; this component never fabricates a transcript
 * or audio result.
 */
export default function LiveConversation() {
  const [language, setLanguage] = useState<Language>('bn-BD')
  const [status, setStatus] = useState<TurnStatus>('idle')
  const [statusMessage, setStatusMessage] = useState('Choose a language, then record a short utterance.')
  const [transcript, setTranscript] = useState('')
  const [reply, setReply] = useState('')
  const [audioUrl, setAudioUrl] = useState('')
  const [providerLabel, setProviderLabel] = useState('')
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<BlobPart[]>([])
  const controllerRef = useRef<AbortController | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const historyRef = useRef<ChatMessage[]>([])
  const recordingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const turnRef = useRef(0)

  const stopPlayback = useCallback(() => {
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.currentTime = 0
      audio.removeAttribute('src')
      audio.load()
    }
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    objectUrlRef.current = null
    setAudioUrl('')
  }, [])

  const releaseMicrophone = useCallback(() => {
    if (recordingTimeoutRef.current) clearTimeout(recordingTimeoutRef.current)
    recordingTimeoutRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    recorderRef.current = null
  }, [])

  const cancelTurn = useCallback((announce = true) => {
    turnRef.current += 1
    controllerRef.current?.abort()
    controllerRef.current = null
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null
      recorder.stop()
    }
    releaseMicrophone()
    stopPlayback()
    if (announce) {
      setStatus('idle')
      setStatusMessage('Turn interrupted. Recording, pending browser requests, and local playback were stopped.')
    }
  }, [releaseMicrophone, stopPlayback])

  useEffect(() => () => {
    turnRef.current += 1
    controllerRef.current?.abort()
    if (recorderRef.current?.state !== 'inactive') recorderRef.current?.stop()
    releaseMicrophone()
    const audio = audioRef.current
    audio?.pause()
    if (audio) audio.removeAttribute('src')
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
  }, [releaseMicrophone])

  const runTurn = useCallback(async (audioBlob: Blob, currentTurn: number) => {
    const controller = new AbortController()
    controllerRef.current = controller
    const { signal } = controller
    try {
      if (audioBlob.size === 0) throw new Error('No microphone audio was captured. Try recording again.')
      setStatus('transcribing')
      setStatusMessage(`Sending the recording to the tenant-scoped ${language === 'bn-BD' ? 'Bangla' : 'English'} ASR pipeline…`)

      const mimeType = audioBlob.type || 'audio/webm'
      const extension = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : mimeType.includes('wav') ? 'wav' : 'webm'
      const form = new FormData()
      form.set('language', language)
      form.set('file', new File([audioBlob], `utterance.${extension}`, { type: mimeType }))
      const asrResponse = await apiFetch('/api/digital-human/asr', { method: 'POST', body: form, signal })
      const asr = await asrResponse.json().catch(() => null) as {
        data?: { transcript?: string; provider?: string }
        error?: string
      } | null
      if (!asrResponse.ok || !asr?.data?.transcript?.trim()) throw responseError(asrResponse.status, asr)
      const recognizedText = asr.data.transcript.trim()
      const asrProvider = asr.data.provider
      if (turnRef.current !== currentTurn) return
      setTranscript(recognizedText)

      setStatus('thinking')
      setStatusMessage('Requesting a tenant-authorized response from the existing ALO AI gateway…')
      const conversation: ChatMessage[] = [
        ...historyRef.current.slice(-8),
        { role: 'user', content: recognizedText },
      ]
      const ai = await jsonRequest<{
        success?: boolean
        data?: { content?: string; provider?: string; model?: string }
        error?: { message?: string }
      }>('/api/ai/chat', {
        messages: [
          { role: 'system', content: language === 'bn-BD'
            ? 'Reply naturally in Bangla (Bangladesh), in a concise form suitable for spoken conversation. Do not claim to have heard anything that is absent from the user transcript.'
            : 'Reply naturally in English, in a concise form suitable for spoken conversation. Do not claim to have heard anything that is absent from the user transcript.' },
          ...conversation.map((message) => ({ role: message.role, content: message.content })),
        ],
        profile: 'free_general',
        temperature: 0.4,
        maxTokens: 400,
      }, signal)
      const answer = ai.data?.content?.trim()
      if (ai.success !== true || !answer) throw new Error(ai.error?.message || 'The configured AI gateway returned no response.')
      if (turnRef.current !== currentTurn) return
      setReply(answer)
      setProviderLabel([asrProvider, ai.data?.provider, ai.data?.model].filter(Boolean).join(' · '))
      const nextHistory: ChatMessage[] = [...conversation, { role: 'assistant', content: answer }]
      historyRef.current = nextHistory.slice(-10)

      setStatusMessage(`Generating ${language === 'bn-BD' ? 'Bangla' : 'English'} speech with the configured TTS engine…`)
      const tts = await jsonRequest<{
        data?: { result?: { status?: string; outputKey?: string; error?: string; provider?: string } }
      }>('/api/voice/tts', { text: answer, language, settings: { format: 'wav' } }, signal)
      const ttsResult = tts.data?.result
      if (ttsResult?.status !== 'completed' || !ttsResult.outputKey) {
        throw new Error(ttsResult?.error || 'The configured TTS engine did not produce playable audio.')
      }
      if (turnRef.current !== currentTurn) return

      const audioResponse = await apiFetch(`/api/storage/files/${encodeURIComponent(ttsResult.outputKey)}`, { signal })
      if (!audioResponse.ok) throw new Error(`Could not retrieve this tenant's generated audio (HTTP ${audioResponse.status}).`)
      const audioBlobResponse = await audioResponse.blob()
      if (!audioBlobResponse.size) throw new Error('The TTS engine returned an empty audio file.')
      const objectUrl = URL.createObjectURL(audioBlobResponse)
      objectUrlRef.current = objectUrl
      setAudioUrl(objectUrl)
      setStatus('speaking')
      setStatusMessage(`Playing actual generated speech${ttsResult.provider ? ` from ${ttsResult.provider}` : ''}. Use Interrupt to stop.`)
      const audio = audioRef.current
      if (!audio) throw new Error('Audio player is not available.')
      audio.src = objectUrl
      await audio.play()
      if (turnRef.current === currentTurn) {
        audio.onended = () => {
          if (turnRef.current === currentTurn) {
            setStatus('idle')
            setStatusMessage('Turn complete. Record another utterance or interrupt playback.')
          }
        }
      }
    } catch (error) {
      if (signal.aborted || turnRef.current !== currentTurn) return
      stopPlayback()
      setStatus('error')
      setStatusMessage(error instanceof Error ? error.message : 'Digital human turn failed.')
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }, [language, stopPlayback])

  const startRecording = useCallback(async () => {
    cancelTurn(false)
    const currentTurn = turnRef.current
    setTranscript('')
    setReply('')
    setProviderLabel('')
    setStatus('requesting-mic')
    setStatusMessage('Requesting microphone permission…')
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('This browser does not provide MediaRecorder microphone capture.')
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      if (turnRef.current !== currentTurn) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      streamRef.current = stream
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type))
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorderRef.current = recorder
      chunksRef.current = []
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunksRef.current.push(event.data) }
      recorder.onerror = () => {
        if (turnRef.current === currentTurn) {
          releaseMicrophone()
          setStatus('error')
          setStatusMessage('The browser microphone recorder encountered an error.')
        }
      }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        chunksRef.current = []
        releaseMicrophone()
        if (turnRef.current === currentTurn) void runTurn(blob, currentTurn)
      }
      recorder.start(250)
      setStatus('recording')
      setStatusMessage(`Recording ${language === 'bn-BD' ? 'Bangla' : 'English'} input. Stop recording to send it to the configured ASR service.`)
      recordingTimeoutRef.current = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop()
      }, 30_000)
    } catch (error) {
      releaseMicrophone()
      if (turnRef.current !== currentTurn) return
      setStatus('error')
      setStatusMessage(error instanceof Error ? error.message : 'Microphone permission or capture failed.')
    }
  }, [cancelTurn, language, releaseMicrophone, runTurn])

  const stopRecording = () => {
    const recorder = recorderRef.current
    if (recorder?.state === 'recording') recorder.stop()
  }

  const interrupt = () => {
    cancelTurn(true)
    setStatusMessage('Interrupted. Local playback and pending browser requests stopped. A provider job already accepted by the server may finish in the background.')
  }

  const busy = status === 'requesting-mic' || status === 'transcribing' || status === 'thinking'

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Live speech conversation">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Live speech turn</h2>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">Uses the current user's authenticated tenant for media upload, ASR, AI response, TTS, and private audio retrieval. Real speech engines must be configured and healthy; this flow reports provider errors rather than substituting fixtures.</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">Language
          <select value={language} onChange={(event) => setLanguage(event.target.value as Language)} disabled={status === 'recording' || busy || status === 'speaking'} className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm" aria-label="Speech language">
            <option value="bn-BD">Bangla (bn-BD)</option>
            <option value="en-US">English (en-US)</option>
          </select>
        </label>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void startRecording()} disabled={status === 'recording' || busy} className="h-10 rounded-md bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-50" data-testid="digital-human-record">
          {status === 'requesting-mic' ? 'Requesting microphone…' : status === 'recording' ? 'Recording…' : 'Record utterance'}
        </button>
        {status === 'recording' && <button type="button" onClick={stopRecording} className="h-10 rounded-md border border-slate-300 px-4 text-sm font-medium">Stop & send</button>}
        {(status === 'recording' || busy || status === 'speaking') && <button type="button" onClick={interrupt} className="h-10 rounded-md border border-rose-300 px-4 text-sm font-medium text-rose-700" data-testid="digital-human-interrupt">Interrupt</button>}
      </div>
      <p className={`mt-3 text-sm ${status === 'error' ? 'text-rose-700' : status === 'speaking' ? 'text-teal-700' : 'text-slate-600'}`} role="status" aria-live="polite" data-testid="digital-human-turn-status">{statusMessage}</p>
      {transcript && <div className="mt-3 rounded-lg bg-slate-50 p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Actual ASR transcript</p><p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{transcript}</p></div>}
      {reply && <div className="mt-3 rounded-lg bg-teal-50 p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-teal-800">ALO AI response{providerLabel ? ` · ${providerLabel}` : ''}</p><p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{reply}</p></div>}
      <audio ref={audioRef} controls className={`mt-3 w-full ${audioUrl ? '' : 'hidden'}`} data-testid="digital-human-response-audio" />
      <p className="mt-3 text-[11px] leading-5 text-slate-500">Capture is a bounded 30-second recording upload, not streaming ASR. Interruption stops local recording/playback and aborts the browser request; a server-side provider job already accepted cannot currently be cancelled by this UI.</p>
    </section>
  )
}
