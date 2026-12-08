'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import type { FacialAnimationAdapter } from '@/lib/digital-human/facial-animation-adapter'
import { startAudioClockPhonemeSync } from '@/lib/digital-human/phoneme-playback'
import { parseTimedPhonemes } from '@/lib/voice/phoneme-timing'

type Language = 'bn-BD' | 'en-US' | 'bn-en'
type TurnStatus = 'idle' | 'requesting-mic' | 'recording' | 'transcribing' | 'thinking' | 'speaking' | 'error'
type SavedMessage = { role: string; content: string; createdAt: string; model?: string | null }
type SessionState = 'ready' | 'capturing' | 'processing' | 'awaiting_tts' | 'completed' | 'failed' | 'cancelled' | 'recovered'
type SessionSnapshot = { sessionId: string; sequence: number; status: SessionState; language?: Language; failureCode?: string }
type SessionAction = Record<string, unknown> & { action: string }
type FailureCode = 'asr_unavailable' | 'asr_failed' | 'ai_unavailable' | 'tts_unavailable' | 'tts_failed' | 'audio_unavailable' | 'recorder_failed'

type AudioLevelRef = { current: number }
type LiveConversationProps = { audioLevelRef?: AudioLevelRef; facialAdapter?: FacialAnimationAdapter | null }

function responseError(status: number, body: unknown): Error & { code?: string; status: number } {
  let message = `Request failed (HTTP ${status})`
  let code: string | undefined
  if (body && typeof body === 'object') {
    const payload = body as { error?: unknown; code?: unknown; data?: { result?: { error?: unknown; notice?: unknown } } }
    if (typeof payload.error === 'string') message = payload.error
    else if (payload.error && typeof payload.error === 'object' && 'message' in payload.error && typeof payload.error.message === 'string') message = payload.error.message
    else if (typeof payload.data?.result?.error === 'string') message = payload.data.result.error
    else if (typeof payload.data?.result?.notice === 'string') message = payload.data.result.notice
    if (typeof payload.code === 'string') code = payload.code
  }
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) })
}

async function jsonRequest<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await apiFetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  })
  const result = await response.json().catch(() => null) as unknown
  if (!response.ok) throw responseError(response.status, result)
  return result as T
}

/**
 * Reuses the authenticated ALO ASR/TTS adapters and AI conversation route.
 * Durable session state and turn sequencing live in the existing tenant-owned
 * Conversation/ConversationMessage store. No local transcript or audio is
 * promoted to a provider result unless the corresponding service succeeds.
 */
export default function LiveConversation({ audioLevelRef, facialAdapter }: LiveConversationProps) {
  const [language, setLanguage] = useState<Language>('bn-BD')
  const [status, setStatus] = useState<TurnStatus>('idle')
  const [statusMessage, setStatusMessage] = useState('Restoring the saved Digital Human session…')
  const [sessionReady, setSessionReady] = useState(false)
  const [sessionSnapshot, setSessionSnapshot] = useState<SessionSnapshot | null>(null)
  const [transcript, setTranscript] = useState('')
  const [transcriptLabel, setTranscriptLabel] = useState('Actual ASR transcript')
  const [reply, setReply] = useState('')
  const [audioUrl, setAudioUrl] = useState('')
  const [providerLabel, setProviderLabel] = useState('')
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<BlobPart[]>([])
  const controllerRef = useRef<AbortController | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const sequenceRef = useRef(0)
  const activeSequenceRef = useRef<number | null>(null)
  const recordingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const turnRef = useRef(0)
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const audioMeterFrameRef = useRef<number | null>(null)
  const audioMeterSequenceRef = useRef<number | null>(null)
  const stopPhonemeSyncRef = useRef<(() => void) | null>(null)

  const postSessionAction = useCallback(async (action: SessionAction, signal?: AbortSignal): Promise<SessionSnapshot> => {
    const result = await jsonRequest<{ session: SessionSnapshot }>('/api/digital-human/session', action, signal)
    if (!result?.session || typeof result.session.sessionId !== 'string') throw new Error('Digital Human session returned an invalid state.')
    return result.session
  }, [])

  const emitAudioLevel = useCallback((level: number) => {
    if (audioLevelRef) audioLevelRef.current = Math.max(0, Math.min(1, level))
  }, [audioLevelRef])

  const stopAudioMeter = useCallback(() => {
    if (audioMeterFrameRef.current !== null) cancelAnimationFrame(audioMeterFrameRef.current)
    audioMeterFrameRef.current = null
    audioMeterSequenceRef.current = null
    emitAudioLevel(0)
  }, [emitAudioLevel])

  const startAudioMeter = useCallback(async (sequence: number) => {
    stopAudioMeter()
    const audio = audioRef.current
    if (!audio) return
    try {
      let context = audioContextRef.current
      let analyser = analyserRef.current
      if (!context || !analyser) {
        context = new AudioContext()
        analyser = context.createAnalyser()
        analyser.fftSize = 1024
        const source = context.createMediaElementSource(audio)
        source.connect(analyser)
        analyser.connect(context.destination)
        audioContextRef.current = context
        analyserRef.current = analyser
      }
      if (context.state === 'suspended') await context.resume()
      const samples = new Uint8Array(analyser.fftSize)
      audioMeterSequenceRef.current = sequence
      const sample = () => {
        if (audioMeterSequenceRef.current !== sequence || audio.paused || audio.ended) {
          emitAudioLevel(0)
          audioMeterFrameRef.current = null
          return
        }
        analyser!.getByteTimeDomainData(samples)
        let squareSum = 0
        for (const value of samples) {
          const centered = (value - 128) / 128
          squareSum += centered * centered
        }
        const rms = Math.sqrt(squareSum / samples.length)
        // This is an amplitude envelope for compatible jaw/mouth morphs, not
        // phoneme recognition and not a claim of phoneme-aligned lip sync.
        emitAudioLevel(Math.min(1, rms * 3.5))
        audioMeterFrameRef.current = requestAnimationFrame(sample)
      }
      sample()
    } catch {
      // Audio playback remains usable when Web Audio analysis is unavailable.
      stopAudioMeter()
    }
  }, [emitAudioLevel, stopAudioMeter])

  const stopPhonemeSync = useCallback(() => {
    stopPhonemeSyncRef.current?.()
    stopPhonemeSyncRef.current = null
  }, [])

  const startPhonemeSync = useCallback((sequence: number, input: unknown): boolean => {
    stopPhonemeSync()
    const audio = audioRef.current
    if (!audio || !facialAdapter) return false
    const timings = parseTimedPhonemes(input)
    if (!timings) return false
    const stop = startAudioClockPhonemeSync({
      adapter: facialAdapter,
      sequence,
      phonemeTimings: timings,
      currentTimeMs: () => Math.round(audio.currentTime * 1000),
    })
    if (!stop) return false
    stopPhonemeSyncRef.current = stop
    return true
  }, [facialAdapter, stopPhonemeSync])

  const refreshSession = useCallback(async (signal?: AbortSignal): Promise<SessionSnapshot> => {
    let session = await postSessionAction({ action: 'open', language }, signal)
    if (['capturing', 'processing', 'awaiting_tts'].includes(session.status) && session.sequence > 0) {
      try {
        session = await postSessionAction({
          action: 'recover',
          sessionId: session.sessionId,
          sequence: session.sequence,
        }, signal)
      } catch (error) {
        // Live browser turns renew a durable heartbeat. Only a stale turn is
        // recoverable; a recent turn may belong to another active tab.
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'TURN_STILL_ACTIVE') throw error
      }
    }
    sessionIdRef.current = session.sessionId
    sequenceRef.current = session.sequence
    setSessionSnapshot(session)
    return session
  }, [language, postSessionAction])

  const stopPlayback = useCallback(() => {
    // Stop the provider-clock scheduler before clearing facial state.
    stopPhonemeSync()
    facialAdapter?.reset()
    const audio = audioRef.current
    if (audio) {
      audio.onended = null
      audio.pause()
      audio.currentTime = 0
      audio.removeAttribute('src')
      audio.load()
    }
    stopAudioMeter()
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    objectUrlRef.current = null
    setAudioUrl('')
  }, [facialAdapter, stopAudioMeter, stopPhonemeSync])

  const releaseMicrophone = useCallback(() => {
    if (recordingTimeoutRef.current) clearTimeout(recordingTimeoutRef.current)
    recordingTimeoutRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    recorderRef.current = null
  }, [])

  const cancelRemoteTurn = useCallback(async (sequence: number): Promise<SessionSnapshot | null> => {
    const sessionId = sessionIdRef.current
    if (!sessionId) return null
    try {
      const session = await postSessionAction({ action: 'cancel', sessionId, sequence })
      setSessionSnapshot(session)
      return session
    } catch {
      // A page teardown may interrupt the request. The durable heartbeat lease
      // lets a later owner recover a turn whose cancellation could not commit.
      return null
    }
  }, [postSessionAction])

  const cancelTurn = useCallback(async (announce = true) => {
    turnRef.current += 1
    const cancelledTurn = turnRef.current
    controllerRef.current?.abort()
    controllerRef.current = null
    const activeSequence = activeSequenceRef.current
    activeSequenceRef.current = null
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null
      recorder.stop()
    }
    releaseMicrophone()
    stopPlayback()
    if (announce && activeSequence !== null) {
      setStatus('thinking')
      setStatusMessage('Stopping local capture/playback and committing durable cancellation…')
    }
    const cancelled = activeSequence === null ? null : await cancelRemoteTurn(activeSequence)
    if (announce && turnRef.current === cancelledTurn) {
      if (activeSequence === null || cancelled) {
        setStatus('idle')
        setStatusMessage(activeSequence === null
          ? 'Local recording/playback stopped; there was no active durable turn to cancel.'
          : 'Turn interrupted. The active durable turn was cancelled for this tenant-scoped session.')
      } else {
        setStatus('error')
        setStatusMessage('Local recording/playback stopped, but server cancellation was not confirmed. Reconnect before starting another turn.')
      }
    }
  }, [cancelRemoteTurn, releaseMicrophone, stopPlayback])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    const restoreConversation = async () => {
      try {
        const session = await refreshSession(controller.signal)
        if (!active || controller.signal.aborted) return
        const detailResponse = await apiFetch(`/api/chat?id=${encodeURIComponent(session.sessionId)}`, { signal: controller.signal })
        const detail = await detailResponse.json().catch(() => null) as { messages?: SavedMessage[] } | null
        if (!detailResponse.ok || !detail) throw responseError(detailResponse.status, detail)
        if (!active || controller.signal.aborted) return

        const messages = detail.messages ?? []
        const lastUser = [...messages].reverse().find((message) => message.role === 'user')
        const lastAgent = [...messages].reverse().find((message) => message.role === 'agent')
        const lastMessage = messages[messages.length - 1]
        setTranscript(lastUser?.content ?? '')
        if (lastUser) setTranscriptLabel('Saved user turn')
        setReply(lastAgent?.content ?? '')
        setProviderLabel(lastAgent?.model ?? '')

        if (['capturing', 'processing', 'awaiting_tts'].includes(session.status)) {
          setStatus('thinking')
          setStatusMessage('A turn is active in this tenant-scoped session. Another request is blocked; live turns renew a heartbeat, and abandoned turns are recovered after the lease expires.')
        } else if (session.status === 'failed' || lastMessage?.role === 'system') {
          setStatus('error')
          setStatusMessage(`Saved Digital Human session restored. The latest turn failed${session.failureCode ? ` (${session.failureCode})` : ''}; no missing reply was fabricated.`)
        } else if (session.status === 'cancelled' || session.status === 'recovered') {
          setStatus('idle')
          setStatusMessage(`Saved Digital Human session restored; its previous in-flight turn was ${session.status}. Start a new turn when ready.`)
        } else {
          setStatus('idle')
          setStatusMessage(session.sequence > 0
            ? 'Saved Digital Human conversation restored. New turns continue in this owner- and tenant-scoped session.'
            : 'Digital Human session ready. Choose a language, then record a short utterance.')
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return
        setStatus('error')
        setStatusMessage(error instanceof Error
          ? `Could not restore the Digital Human session: ${error.message}`
          : 'Could not restore the Digital Human session.')
      } finally {
        if (active) setSessionReady(true)
      }
    }

    void restoreConversation()
    return () => {
      active = false
      controller.abort()
      const activeSequence = activeSequenceRef.current
      activeSequenceRef.current = null
      if (activeSequence !== null) cancelRemoteTurn(activeSequence)
    }
  }, [cancelRemoteTurn, refreshSession])

  const finishRemoteTurn = useCallback(async (sequence: number, action: SessionAction): Promise<SessionSnapshot> => {
    const session = await postSessionAction(action)
    sequenceRef.current = Math.max(sequenceRef.current, session.sequence)
    setSessionSnapshot(session)
    if (activeSequenceRef.current === sequence) activeSequenceRef.current = null
    return session
  }, [postSessionAction])

  const runTurn = useCallback(async (audioBlob: Blob, currentTurn: number, sessionSequence: number) => {
    const sessionId = sessionIdRef.current
    if (!sessionId) {
      setStatus('error')
      setStatusMessage('Digital Human session is not ready; reopen the panel and try again.')
      return
    }
    const controller = new AbortController()
    controllerRef.current = controller
    const { signal } = controller
    let failureCode: FailureCode = 'asr_failed'
    try {
      if (audioBlob.size === 0) throw new Error('No microphone audio was captured. Try recording again.')
      setStatus('transcribing')
      const languageLabel = language === 'bn-BD' ? 'Bangla' : language === 'en-US' ? 'English' : 'mixed Bangla-English'
      setStatusMessage(`Sending the recording to the tenant-scoped ${languageLabel} ASR provider…`)

      const mimeType = audioBlob.type || 'audio/webm'
      const extension = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : mimeType.includes('wav') ? 'wav' : 'webm'
      const form = new FormData()
      form.set('language', language)
      form.set('file', new File([audioBlob], `utterance.${extension}`, { type: mimeType }))
      const asrResponse = await apiFetch('/api/digital-human/asr', { method: 'POST', body: form, signal })
      const asr = await asrResponse.json().catch(() => null) as {
        data?: { transcript?: string; provider?: string }
        error?: string
        code?: string
      } | null
      if (!asrResponse.ok || !asr?.data?.transcript?.trim()) {
        failureCode = asr?.code === 'SPEECH_PROVIDER_UNAVAILABLE' ? 'asr_unavailable' : 'asr_failed'
        throw responseError(asrResponse.status, asr)
      }
      const recognizedText = asr.data.transcript.trim()
      const asrProvider = asr.data.provider
      if (turnRef.current !== currentTurn) return
      setTranscript(recognizedText)
      setTranscriptLabel('Actual ASR transcript')

      failureCode = 'ai_unavailable'
      setStatus('thinking')
      setStatusMessage('Requesting a tenant-scoped reply through the existing ALO AI gateway…')
      const aiResponse = await apiFetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: recognizedText,
          conversationId: sessionId,
          digitalHumanSequence: sessionSequence,
          speechLanguage: language,
        }),
        signal,
      })
      const ai = await aiResponse.json().catch(() => null) as {
        conversationId?: string
        message?: { content?: string; model?: string }
        provider?: string
        error?: string
        failed?: boolean
        code?: string
      } | null
      const answer = ai?.message?.content?.trim()
      if (!aiResponse.ok || ai?.failed === true || !answer) throw responseError(aiResponse.status, ai)
      if (turnRef.current !== currentTurn) return
      setReply(answer)
      setProviderLabel([asrProvider, ai?.provider, ai?.message?.model].filter(Boolean).join(' · '))

      failureCode = 'tts_unavailable'
      setStatusMessage(`Generating ${languageLabel} speech with the configured ALO TTS provider…`)
      const tts = await jsonRequest<{
        data?: { result?: { jobId?: string; status?: string; outputKey?: string; error?: string; provider?: string; phonemeTimings?: unknown } }
      }>('/api/voice/tts', { text: answer, language, settings: { format: 'wav' } }, signal)
      const ttsResult = tts.data?.result
      if (ttsResult?.status !== 'completed' || !ttsResult.outputKey || !ttsResult.jobId) {
        failureCode = ttsResult?.error === 'no_speech_provider_configured' ? 'tts_unavailable' : 'tts_failed'
        throw new Error(ttsResult?.error || 'The configured TTS engine did not produce playable audio.')
      }
      if (turnRef.current !== currentTurn) return

      failureCode = 'audio_unavailable'
      const audioResponse = await apiFetch(`/api/storage/files/${encodeURIComponent(ttsResult.outputKey)}`, { signal })
      if (!audioResponse.ok) throw new Error(`Could not retrieve this tenant's generated audio (HTTP ${audioResponse.status}).`)
      const audioBlobResponse = await audioResponse.blob()
      if (!audioBlobResponse.size) throw new Error('The TTS engine returned an empty audio file.')
      const objectUrl = URL.createObjectURL(audioBlobResponse)
      objectUrlRef.current = objectUrl
      setAudioUrl(objectUrl)
      setStatus('speaking')
      const audio = audioRef.current
      if (!audio) throw new Error('Audio player is not available.')
      audio.src = objectUrl
      audio.onended = () => {
        stopPhonemeSync()
        stopAudioMeter()
        facialAdapter?.reset()
        if (turnRef.current !== currentTurn) return
        void finishRemoteTurn(sessionSequence, {
          action: 'complete', sessionId, sequence: sessionSequence, ttsJobId: ttsResult.jobId,
        }).then(() => {
          setStatus('idle')
          setStatusMessage('Turn complete. Record another utterance or interrupt playback.')
        }).catch((error) => {
          activeSequenceRef.current = null
          setSessionSnapshot((current) => current ? { ...current } : current)
          setStatus('error')
          setStatusMessage(error instanceof Error ? error.message : 'Could not finalize the Digital Human turn.')
        })
      }
      await audio.play()
      if (turnRef.current === currentTurn) {
        const synchronized = startPhonemeSync(sessionSequence, ttsResult.phonemeTimings)
        const alignmentMessage = synchronized
          ? `Provider-aligned phoneme frames are driving the ${facialAdapter?.capabilities.visemes.length ?? 0}/15 supported mouth channels; unsupported consonants fail closed.`
          : 'The provider returned no valid phoneme-alignment timings; synchronized facial lip-sync is not claimed for this turn.'
        setStatusMessage(`Playing actual generated speech${ttsResult.provider ? ` from ${ttsResult.provider}` : ''}. ${alignmentMessage} Use Interrupt to cancel.`)
        void startAudioMeter(sessionSequence)
      }
    } catch (error) {
      if (signal.aborted || turnRef.current !== currentTurn) return
      stopPlayback()
      const sessionIdForFailure = sessionIdRef.current
      let finalSession: SessionSnapshot | undefined
      if (sessionIdForFailure && activeSequenceRef.current === sessionSequence) {
        try {
          finalSession = await finishRemoteTurn(sessionSequence, {
            action: 'fail', sessionId: sessionIdForFailure, sequence: sessionSequence, code: failureCode,
          })
        } catch {
          activeSequenceRef.current = null
          setSessionSnapshot((current) => current ? { ...current } : current)
          finalSession = await refreshSession().catch(() => undefined)
        }
      }
      if (finalSession?.status === 'cancelled' || finalSession?.status === 'recovered') {
        setStatus('idle')
        setStatusMessage(`The Digital Human turn was ${finalSession.status}; its late provider result was discarded.`)
        return
      }
      setStatus('error')
      setStatusMessage(error instanceof Error ? error.message : 'Digital Human turn failed.')
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }, [facialAdapter, finishRemoteTurn, language, refreshSession, startAudioMeter, startPhonemeSync, stopAudioMeter, stopPhonemeSync, stopPlayback])

  const failActiveTurn = useCallback((sequence: number, code: FailureCode) => {
    const sessionId = sessionIdRef.current
    if (!sessionId || activeSequenceRef.current !== sequence) return
    void finishRemoteTurn(sequence, { action: 'fail', sessionId, sequence, code })
      .catch(() => undefined)
  }, [finishRemoteTurn])

  useEffect(() => {
    const sessionId = sessionSnapshot?.sessionId
    const sequence = sessionSnapshot?.sequence
    if (!sessionId || !sequence || !['capturing', 'processing', 'awaiting_tts'].includes(sessionSnapshot.status) || activeSequenceRef.current !== sequence) return
    let stopped = false
    let pending = false
    const heartbeat = async () => {
      if (stopped || pending || activeSequenceRef.current !== sequence) return
      pending = true
      try {
        const session = await postSessionAction({ action: 'heartbeat', sessionId, sequence })
        if (!stopped && activeSequenceRef.current === sequence) setSessionSnapshot(session)
      } catch {
        // The next interval retries. A concurrent transition may win the
        // ledger compare-and-set; it is not a reason to fabricate failure.
      } finally {
        pending = false
      }
    }
    const timer = setInterval(() => { void heartbeat() }, 25_000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [postSessionAction, sessionSnapshot])

  useEffect(() => {
    if (!sessionSnapshot || !['capturing', 'processing', 'awaiting_tts'].includes(sessionSnapshot.status) || activeSequenceRef.current === sessionSnapshot.sequence) return
    let stopped = false
    let pending = false
    const refresh = async () => {
      if (stopped || pending) return
      pending = true
      try {
        const session = await refreshSession()
        if (stopped) return
        if (['capturing', 'processing', 'awaiting_tts'].includes(session.status)) {
          setStatus('thinking')
          setStatusMessage('A turn is still active elsewhere. Its heartbeat is being checked; no competing turn will be started.')
        } else if (session.status === 'recovered') {
          setStatus('idle')
          setStatusMessage('An abandoned Digital Human turn was recovered after its heartbeat lease expired. Start a new turn when ready.')
        } else if (session.status === 'cancelled' || session.status === 'completed') {
          setStatus('idle')
          setStatusMessage(`The other Digital Human turn is ${session.status}. Start a new turn when ready.`)
        } else if (session.status === 'failed') {
          setStatus('error')
          setStatusMessage(`The other Digital Human turn failed${session.failureCode ? ` (${session.failureCode})` : ''}. No reply or audio was fabricated.`)
        }
      } catch {
        // Keep the current durable state visible. A manual retry occurs when
        // the user revisits the panel; transient polling errors are not results.
      } finally {
        pending = false
      }
    }
    const timer = setInterval(() => { void refresh() }, 15_000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [refreshSession, sessionSnapshot])

  const startRecording = useCallback(async () => {
    turnRef.current += 1
    const currentTurn = turnRef.current
    setTranscript('')
    setTranscriptLabel('Actual ASR transcript')
    setReply('')
    setProviderLabel('')
    setStatus('requesting-mic')
    setStatusMessage('Requesting microphone permission…')
    let startedSequence: number | null = null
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

      const session = await refreshSession()
      if (turnRef.current !== currentTurn) {
        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        return
      }
      const started = await postSessionAction({
        action: 'start',
        sessionId: session.sessionId,
        expectedSequence: session.sequence,
        language,
      })
      startedSequence = started.sequence
      sessionIdRef.current = started.sessionId
      sequenceRef.current = started.sequence
      setSessionSnapshot(started)
      activeSequenceRef.current = started.sequence
      if (turnRef.current !== currentTurn) {
        cancelRemoteTurn(started.sequence)
        releaseMicrophone()
        activeSequenceRef.current = null
        return
      }

      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type))
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorderRef.current = recorder
      chunksRef.current = []
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunksRef.current.push(event.data) }
      recorder.onerror = () => {
        if (turnRef.current === currentTurn) {
          releaseMicrophone()
          failActiveTurn(started.sequence, 'recorder_failed')
          activeSequenceRef.current = null
          setStatus('error')
          setStatusMessage('The browser microphone recorder encountered an error; the session turn was failed honestly.')
        }
      }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        chunksRef.current = []
        releaseMicrophone()
        if (turnRef.current === currentTurn) void runTurn(blob, currentTurn, started.sequence)
      }
      recorder.start(250)
      setStatus('recording')
      setStatusMessage(`Recording ${language === 'bn-BD' ? 'Bangla' : language === 'en-US' ? 'English' : 'mixed Bangla-English'} input. Stop to send it to the configured ASR provider.`)
      recordingTimeoutRef.current = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop()
      }, 30_000)
    } catch (error) {
      releaseMicrophone()
      if (startedSequence !== null) failActiveTurn(startedSequence, 'recorder_failed')
      if (turnRef.current !== currentTurn) return
      setStatus('error')
      setStatusMessage(error instanceof Error ? error.message : 'Microphone permission or capture failed.')
    }
  }, [cancelRemoteTurn, failActiveTurn, language, postSessionAction, refreshSession, releaseMicrophone, runTurn])

  const stopRecording = () => {
    const recorder = recorderRef.current
    if (recorder?.state === 'recording') recorder.stop()
  }

  const interrupt = () => {
    const localSequence = activeSequenceRef.current
    if (localSequence === null && sessionSnapshot && ['capturing', 'processing', 'awaiting_tts'].includes(sessionSnapshot.status)) {
      turnRef.current += 1
      const sequence = sessionSnapshot.sequence
      setStatus('thinking')
      setStatusMessage('Requesting cancellation of the active tenant-scoped turn…')
      void cancelRemoteTurn(sequence).then((session) => {
        if (!session) {
          setStatus('error')
          setStatusMessage('Cancellation was not confirmed by the session service. No new turn can start until its state is refreshed.')
          return
        }
        setStatus('idle')
        setStatusMessage('The active Digital Human turn was cancelled for this tenant-scoped session.')
      })
      return
    }
    void cancelTurn(true)
  }

  useEffect(() => () => {
    turnRef.current += 1
    controllerRef.current?.abort()
    if (recorderRef.current?.state !== 'inactive') recorderRef.current?.stop()
    releaseMicrophone()
    const audio = audioRef.current
    audio?.pause()
    if (audio) {
      audio.onended = null
      audio.removeAttribute('src')
    }
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    stopPhonemeSync()
    stopAudioMeter()
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      void audioContextRef.current.close().catch(() => undefined)
    }
  }, [releaseMicrophone, stopAudioMeter, stopPhonemeSync])

  const busy = status === 'requesting-mic' || status === 'transcribing' || status === 'thinking'
  const sessionInFlight = Boolean(sessionSnapshot && ['capturing', 'processing', 'awaiting_tts'].includes(sessionSnapshot.status))
  const facialSyncMessage = [
    facialAdapter
      ? `Loaded face adapter: ${facialAdapter.capabilities.visemes.length}/15 viseme channels, jaw ${facialAdapter.capabilities.jaw ? 'available' : 'unavailable'}, blink ${facialAdapter.capabilities.blink.bilateral || (facialAdapter.capabilities.blink.left && facialAdapter.capabilities.blink.right) ? 'available' : 'unavailable'}, gaze ${facialAdapter.capabilities.gaze ? 'available' : 'unavailable'}.`
      : 'No face adapter has loaded.',
    'Provider-aligned phoneme frames are consumed only when a configured TTS engine returns valid timing metadata; otherwise RMS amplitude is not phoneme-aligned lip sync. Interrupt and completion stop the audio-clock scheduler and reset facial state.',
  ].join(' ')

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Live speech conversation">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Live speech turn</h2>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">Uses the authenticated tenant's existing ASR, AI chat and TTS services with a durable, owner-scoped session and monotonic turn sequence. Provider failures remain visible; no transcript or audio fixtures are used.</p>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500" role="status" data-testid="digital-human-facial-sync-status">{facialSyncMessage}</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">Language
          <select value={language} onChange={(event) => setLanguage(event.target.value as Language)} disabled={status === 'recording' || busy || status === 'speaking'} className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm" aria-label="Speech language">
            <option value="bn-BD">Bangla (bn-BD)</option>
            <option value="en-US">English (en-US)</option>
            <option value="bn-en">Bangla + English (mixed)</option>
          </select>
        </label>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void startRecording()} disabled={!sessionReady || !sessionSnapshot || sessionInFlight || status === 'recording' || busy || status === 'speaking'} className="h-10 rounded-md bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-50" data-testid="digital-human-record">
          {!sessionReady ? 'Restoring session…' : status === 'requesting-mic' ? 'Requesting microphone…' : status === 'recording' ? 'Recording…' : 'Record utterance'}
        </button>
        {status === 'recording' && <button type="button" onClick={stopRecording} className="h-10 rounded-md border border-slate-300 px-4 text-sm font-medium">Stop & send</button>}
        {(status === 'recording' || busy || status === 'speaking') && <button type="button" onClick={interrupt} className="h-10 rounded-md border border-rose-300 px-4 text-sm font-medium text-rose-700" data-testid="digital-human-interrupt">Interrupt</button>}
      </div>
      <p className={`mt-3 text-sm ${status === 'error' ? 'text-rose-700' : status === 'speaking' ? 'text-teal-700' : 'text-slate-600'}`} role="status" aria-live="polite" data-testid="digital-human-turn-status">{statusMessage}</p>
      <p className="mt-1 text-[11px] text-slate-500" data-testid="digital-human-session-status">{sessionReady ? `Durable session · sequence ${sessionSnapshot?.sequence ?? 0}` : 'Restoring tenant-scoped session…'}</p>
      {transcript && <div className="mt-3 rounded-lg bg-slate-50 p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{transcriptLabel}</p><p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{transcript}</p></div>}
      {reply && <div className="mt-3 rounded-lg bg-teal-50 p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-teal-800">ALO AI response{providerLabel ? ` · ${providerLabel}` : ''}</p><p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{reply}</p></div>}
      <audio ref={audioRef} controls className={`mt-3 w-full ${audioUrl ? '' : 'hidden'}`} data-testid="digital-human-response-audio" />
      <p className="mt-3 text-[11px] leading-5 text-slate-500">Capture is a bounded 30-second recording upload, not streaming ASR. Interrupt writes a durable cancellation event and aborts browser/provider requests where supported; a non-cooperative AI provider may finish server-side, but its late reply is rejected by the session sequence guard.</p>
    </section>
  )
}
