'use client'

import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type FormEvent,
  type ReactNode,
  type Ref,
} from 'react'
import {
  Bot,
  CheckCircle2,
  LoaderCircle,
  Mail,
  MessageCircle,
  Send,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'

type ChatRole = 'user' | 'assistant'
type ChatMessage = { id: string; role: ChatRole; content: string; failed?: boolean }
type FollowUpStatus = 'prompt' | 'sending' | 'submitted' | 'skipped' | 'failed'

const MAX_MESSAGE_CHARS = 1200
const MAX_CONVERSATION_CHARS = 3000
const GREETING_ID = 'public-assistant-greeting'
const GREETING = 'Hi! I’m ALO Labs’ website assistant. Ask about our public services, AI software, or how to get started. I can reply in Bangla or English.'
const FOLLOW_UP_MESSAGE = 'The visitor opted in to receive an email follow-up after using the public website assistant. No chat transcript was included.'
const DISMISSED_STORAGE_KEY = 'alo-public-assistant-dismissed-for-tab'
const WIDGET_POSITION = {
  right: 'max(0.75rem, env(safe-area-inset-right))',
  bottom: 'max(0.75rem, env(safe-area-inset-bottom))',
}

function randomId(): string {
  return globalThis.crypto.randomUUID()
}

function isBangla(text: string): boolean {
  return /[\u0980-\u09FF]/.test(text)
}

function speakOnDevice(text: string): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) return false
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  const language = isBangla(text) ? 'bn-BD' : 'en-US'
  utterance.lang = language
  const voices = window.speechSynthesis.getVoices()
  const voice = voices.find((item) => item.lang.toLowerCase() === language.toLowerCase())
    ?? voices.find((item) => item.lang.toLowerCase().startsWith(language.split('-')[0].toLowerCase()))
  if (voice) utterance.voice = voice
  window.speechSynthesis.speak(utterance)
  return true
}

function Button({
  children,
  className = '',
  ref,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      {...props}
      ref={ref}
      className={`inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00309C] focus-visible:ring-offset-2 focus-visible:ring-offset-white disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  )
}

function AssistantAvatar({ small = false }: { small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative isolate grid shrink-0 place-items-center overflow-hidden rounded-full border border-white/90 bg-[radial-gradient(circle_at_32%_23%,#ffffff_0%,#eaf9ff_28%,#9dd8ff_58%,#4b8de8_82%,#00309c_100%)] text-[#00309C] shadow-[inset_0_1px_5px_rgba(255,255,255,.95),inset_0_-3px_8px_rgba(0,48,156,.22),0_4px_12px_rgba(0,48,156,.16)] ${small ? 'h-10 w-10' : 'h-11 w-11'}`}
    >
      <span className="absolute inset-0 bg-[radial-gradient(ellipse_at_28%_20%,rgba(255,255,255,.95),transparent_38%)]" />
      <Bot size={small ? 19 : 21} strokeWidth={1.8} className="relative z-10 drop-shadow-sm" />
      <span className="absolute right-[19%] top-[19%] h-1.5 w-1.5 rounded-full bg-cyan-200 shadow-[0_0_8px_2px_rgba(34,211,238,.8)]" />
      <span className="absolute bottom-[22%] left-[18%] h-1 w-1 rounded-full bg-[#FC5400] shadow-[0_0_6px_rgba(252,84,0,.45)]" />
    </span>
  )
}

function freshGreeting(): ChatMessage[] {
  return [{ id: GREETING_ID, role: 'assistant', content: GREETING }]
}

export function VisitorAssistantWidget() {
  const [open, setOpen] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [visibilityReady, setVisibilityReady] = useState(false)
  const [voiceReplies, setVoiceReplies] = useState(false)
  const [speechAvailable, setSpeechAvailable] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>(freshGreeting)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ended, setEnded] = useState(false)
  const [followUpStatus, setFollowUpStatus] = useState<FollowUpStatus | null>(null)
  const [email, setEmail] = useState('')
  const [consent, setConsent] = useState(false)
  const [honeypot, setHoneypot] = useState('')
  const [emailError, setEmailError] = useState('')
  const sessionId = useRef<string | null>(null)
  const abortController = useRef<AbortController | null>(null)
  const voiceRepliesRef = useRef(false)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const messageList = useRef<HTMLDivElement>(null)
  const panelWasOpen = useRef(false)

  useEffect(() => {
    let wasDismissed = false
    try {
      wasDismissed = window.sessionStorage.getItem(DISMISSED_STORAGE_KEY) === '1'
    } catch {
      // Storage can be unavailable in private browsing or hardened contexts.
      // The assistant remains usable; no cookie or persistent fallback is used.
    }
    setDismissed(wasDismissed)
    setVisibilityReady(true)
    setSpeechAvailable(
      'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window,
    )

    return () => {
      abortController.current?.abort()
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    }
  }, [])

  useEffect(() => {
    if (open && messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight
  }, [open, messages, busy, ended, followUpStatus])

  useEffect(() => {
    if (open) {
      panelWasOpen.current = true
      closeRef.current?.focus()
    } else if (panelWasOpen.current && !dismissed) {
      panelWasOpen.current = false
      launcherRef.current?.focus({ preventScroll: true })
    }
  }, [open, dismissed])

  function resetConversation() {
    abortController.current?.abort()
    abortController.current = null
    sessionId.current = null
    voiceRepliesRef.current = false
    setVoiceReplies(false)
    setMessages(freshGreeting())
    setDraft('')
    setBusy(false)
    setError('')
    setEnded(false)
    setFollowUpStatus(null)
    setEmail('')
    setConsent(false)
    setHoneypot('')
    setEmailError('')
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
  }

  function openAssistant() {
    resetConversation()
    setOpen(true)
  }

  function closeConversation() {
    setOpen(false)
    resetConversation()
  }

  function hideForThisTab() {
    closeConversation()
    setDismissed(true)
    try {
      window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, '1')
    } catch {
      // The current tab still hides the launcher; it simply will not persist.
    }
  }

  function toggleVoiceReplies() {
    if (!speechAvailable) {
      setError('Voice playback is not supported by this browser. Text chat still works normally.')
      return
    }
    const next = !voiceReplies
    voiceRepliesRef.current = next
    setVoiceReplies(next)
    if (!next && 'speechSynthesis' in window) window.speechSynthesis.cancel()
    setError('')
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = draft.trim()
    if (!text || busy || ended || text.length > MAX_MESSAGE_CHARS) return

    const session = sessionId.current ?? randomId()
    sessionId.current = session
    const turnId = randomId()
    const requestController = new AbortController()
    abortController.current?.abort()
    abortController.current = requestController
    const userMessage: ChatMessage = { id: turnId, role: 'user', content: text }
    const priorMessages = messages
      .filter((message) => message.id !== GREETING_ID && !message.failed)
      .slice(-8)
    const history: Array<{ role: ChatRole; content: string }> = []
    let conversationChars = text.length
    for (const message of [...priorMessages].reverse()) {
      const content = message.content.slice(0, MAX_MESSAGE_CHARS)
      if (conversationChars + content.length > MAX_CONVERSATION_CHARS) continue
      history.unshift({ role: message.role, content })
      conversationChars += content.length
    }

    setMessages((current) => [...current, userMessage])
    setDraft('')
    setBusy(true)
    setError('')

    try {
      const response = await fetch('/api/public/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({ sessionId: session, turnId, message: text, history }),
        signal: requestController.signal,
      })
      const payload = await response.json().catch(() => ({})) as { response?: unknown; error?: unknown }
      if (!response.ok || typeof payload.response !== 'string' || !payload.response.trim()) {
        throw new Error(typeof payload.error === 'string' ? payload.error : 'The assistant is temporarily unavailable.')
      }
      const answer = payload.response.trim().slice(0, 6000)
      setMessages((current) => [...current, { id: randomId(), role: 'assistant', content: answer }])
      if (voiceRepliesRef.current) {
        const spoken = speakOnDevice(answer)
        if (!spoken) setError('Voice playback is unavailable on this device. The written reply is still shown above.')
      }
    } catch (sendError) {
      if (!requestController.signal.aborted) {
        setMessages((current) => current.map((message) => message.id === turnId ? { ...message, failed: true } : message))
        setError(sendError instanceof Error
          ? `${sendError.message} You can still contact the ALO Labs team.`
          : 'The assistant is temporarily unavailable. You can still contact the ALO Labs team.')
      }
    } finally {
      if (abortController.current === requestController) {
        abortController.current = null
        setBusy(false)
      }
    }
  }

  function endConversation() {
    if (busy) return
    setEnded(true)
    setFollowUpStatus('prompt')
    setEmailError('')
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
  }

  function skipFollowUp() {
    setFollowUpStatus('skipped')
    setEmail('')
    setConsent(false)
    setHoneypot('')
    setEmailError('')
  }

  async function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!consent || followUpStatus === 'sending') return
    setFollowUpStatus('sending')
    setEmailError('')
    try {
      const response = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({
          name: 'Website visitor',
          email: email.trim(),
          subject: 'Optional follow-up requested from the website assistant',
          topic: 'Website assistant follow-up',
          message: FOLLOW_UP_MESSAGE,
          contactMethod: 'Email',
          consent: true,
          company_website: honeypot,
        }),
      })
      const payload = await response.json().catch(() => ({})) as { ok?: unknown; message?: unknown }
      if (!response.ok || payload.ok !== true) {
        throw new Error(typeof payload.message === 'string' ? payload.message : 'We could not send that request. Please try again.')
      }
      setFollowUpStatus('submitted')
      setEmail('')
      setConsent(false)
      setHoneypot('')
    } catch (submitError) {
      setFollowUpStatus('failed')
      setEmailError(submitError instanceof Error ? submitError.message : 'We could not send that request. Please try again.')
    }
  }

  const successfulUserTurns = messages.filter((message) => message.role === 'user' && !message.failed).length
  const hasAssistantReply = messages.some((message) => message.role === 'assistant' && message.id !== GREETING_ID)

  if (!visibilityReady || dismissed) return null

  return (
    <div className="fixed z-[60] font-sans text-slate-900" style={WIDGET_POSITION}>
      {!open && (
        <div className="flex items-center gap-1.5 rounded-full">
          <Button
            ref={launcherRef}
            type="button"
            aria-label="Ask ALO AI"
            aria-expanded={false}
            aria-controls="visitor-assistant-dialog"
            onClick={openAssistant}
            className="min-h-12 rounded-full border border-[#cbd8eb] bg-white/95 px-3.5 text-sm font-bold text-[#00309C] shadow-[0_8px_28px_rgba(15,42,91,.16)] backdrop-blur-sm hover:-translate-y-0.5 hover:border-[#8da9d6] hover:shadow-[0_12px_34px_rgba(15,42,91,.2)] motion-reduce:hover:translate-y-0"
          >
            <AssistantAvatar small />
            <span className="pr-0.5">Ask ALO AI</span>
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_8px_2px_rgba(34,211,238,.34)]" />
          </Button>
          <Button
            type="button"
            aria-label="Hide assistant for this tab"
            title="Hide assistant for this tab"
            onClick={hideForThisTab}
            className="h-9 w-9 rounded-full border border-[#d7e0ed] bg-white/95 p-0 text-slate-500 shadow-[0_4px_16px_rgba(15,42,91,.12)] hover:bg-slate-50 hover:text-[#00309C]"
          >
            <X size={15} aria-hidden="true" />
          </Button>
        </div>
      )}

      {open && (
        <section
          id="visitor-assistant-dialog"
          role="dialog"
          aria-modal="false"
          aria-labelledby="visitor-assistant-title"
          aria-describedby="visitor-assistant-description"
          onKeyDown={(event) => {
            if (event.key === 'Escape') closeConversation()
          }}
          className="flex max-h-[min(32rem,calc(100dvh-1.5rem))] flex-col overflow-hidden rounded-2xl border border-[#d7e0ed] bg-white text-slate-800 shadow-[0_20px_70px_rgba(9,30,66,.2)] ring-1 ring-white/80"
          style={{
            width: 'min(24rem, calc(100vw - env(safe-area-inset-left) - env(safe-area-inset-right) - 1.5rem))',
            height: 'min(32rem, calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 1.5rem))',
          }}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-[#e7edf5] bg-[linear-gradient(115deg,#ffffff_35%,#f4f8ff_100%)] px-4 py-3">
            <AssistantAvatar />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 id="visitor-assistant-title" className="truncate text-sm font-bold tracking-tight text-[#162847]">Ask ALO AI</h2>
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400 shadow-[0_0_7px_2px_rgba(34,211,238,.34)]" />
              </div>
              <p id="visitor-assistant-description" className="mt-0.5 text-[11px] leading-snug text-slate-600">Public information · no account needed</p>
            </div>
            <Button
              type="button"
              aria-label={voiceReplies ? 'Turn off voice replies' : 'Turn on voice replies'}
              aria-pressed={voiceReplies}
              title={speechAvailable ? 'Read new replies aloud on this device' : 'Voice playback is not supported by this browser'}
              disabled={!speechAvailable}
              onClick={toggleVoiceReplies}
              className={`h-10 w-10 shrink-0 rounded-xl border p-0 ${voiceReplies ? 'border-[#91aee0] bg-[#eaf1ff] text-[#00309C]' : 'border-[#dbe4f0] bg-white text-slate-600 hover:bg-[#f5f8fc]'}`}
            >
              {voiceReplies ? <Volume2 size={18} aria-hidden="true" /> : <VolumeX size={18} aria-hidden="true" />}
            </Button>
            <Button
              ref={closeRef}
              type="button"
              aria-label="Close assistant"
              onClick={closeConversation}
              className="h-10 w-10 shrink-0 rounded-xl border border-[#dbe4f0] bg-white p-0 text-slate-600 hover:bg-[#f5f8fc] hover:text-[#00309C]"
            >
              <X size={18} aria-hidden="true" />
            </Button>
          </header>

          <div ref={messageList} role="log" aria-live="polite" aria-label="Conversation messages" className="flex-1 space-y-3 overflow-y-auto bg-[radial-gradient(ellipse_at_top_right,rgba(80,154,255,.06),transparent_42%)] px-4 py-4">
            {messages.map((message) => (
              <div key={message.id} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed ${
                  message.role === 'user'
                    ? 'rounded-br-md bg-[#00309C] text-white shadow-[0_4px_12px_rgba(0,48,156,.12)]'
                    : 'rounded-bl-md border border-[#e1eaf6] bg-[#f4f8ff] text-[#26364f]'
                } ${message.failed ? 'opacity-65' : ''}`}>
                  {message.content}
                  {message.failed && <span className="mt-1 block text-[10px] text-amber-100">Not sent — you can try again.</span>}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-start" aria-label="Assistant is replying">
                <div className="flex items-center gap-2 rounded-2xl rounded-bl-md border border-[#e1eaf6] bg-[#f4f8ff] px-3.5 py-2.5 text-xs text-slate-600">
                  <LoaderCircle size={14} className="animate-spin text-[#1f65c7]" aria-hidden="true" /> Thinking…
                </div>
              </div>
            )}
          </div>

          {error && (
            <div role="alert" className="mx-4 mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
              {error} <a href="/site/start-a-project" className="font-semibold text-[#00309C] underline underline-offset-2">Contact us</a>.
            </div>
          )}

          {!ended ? (
            <>
              <form onSubmit={sendMessage} className="flex shrink-0 items-center gap-2 border-t border-[#e7edf5] bg-white px-3 py-3">
                <label className="sr-only" htmlFor="visitor-assistant-message">Write a message</label>
                <input
                  id="visitor-assistant-message"
                  type="text"
                  value={draft}
                  maxLength={MAX_MESSAGE_CHARS}
                  onChange={(event) => setDraft(event.target.value)}
                  disabled={busy}
                  placeholder="Ask in Bangla or English…"
                  autoComplete="off"
                  className="h-11 min-w-0 flex-1 rounded-xl border border-[#cbd6e5] bg-white px-3 text-sm text-slate-900 outline-none placeholder:text-slate-500 focus:border-[#4779c9] focus:ring-2 focus:ring-[#00309C]/15 disabled:opacity-60"
                />
                <Button type="submit" aria-label="Send message" disabled={busy || !draft.trim()} className="h-11 w-11 shrink-0 rounded-xl bg-[#00309C] p-0 text-white shadow-sm hover:bg-[#00277d]">
                  {busy ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
                </Button>
              </form>
              <div className="flex shrink-0 items-start justify-between gap-3 bg-white px-4 pb-3">
                <p className="max-w-[265px] text-[10px] leading-relaxed text-slate-600">
                  Don’t share passwords or secrets. Your message is sent to ALO Labs’ configured AI service. Optional voice playback uses this device; this widget never opens your microphone. <a href="/site/privacy" className="font-medium text-[#00309C] underline underline-offset-2">Privacy notice</a>.
                </p>
                {hasAssistantReply && successfulUserTurns > 0 && (
                  <button type="button" onClick={endConversation} disabled={busy} className="shrink-0 pt-0.5 text-[10px] font-semibold text-[#00309C] underline decoration-[#93a9d1] underline-offset-4 hover:text-[#FC5400] disabled:opacity-50">
                    End chat
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="shrink-0 border-t border-[#e7edf5] bg-[#f8fafd] p-4">
              {followUpStatus === 'submitted' ? (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900" role="status">
                  <CheckCircle2 size={17} className="mt-0.5 shrink-0" aria-hidden="true" /> Thanks — we’ve received your follow-up request. Your chat transcript was not sent.
                </div>
              ) : followUpStatus === 'skipped' ? (
                <div className="flex items-center justify-between gap-2 text-xs text-slate-700" role="status">
                  <span>No email needed. Thanks for chatting.</span>
                  <button type="button" onClick={() => { setEnded(false); setFollowUpStatus(null) }} className="font-semibold text-[#00309C] underline underline-offset-4">Continue chat</button>
                </div>
              ) : (
                <>
                  <div className="mb-3 flex items-start gap-2">
                    <Mail size={16} className="mt-0.5 shrink-0 text-[#FC5400]" aria-hidden="true" />
                    <div>
                      <p className="text-xs font-semibold text-[#162847]">Would you like an email follow-up?</p>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-600">Optional. We’ll only send your email and a short follow-up request — not your conversation transcript.</p>
                    </div>
                  </div>
                  <form onSubmit={submitEmail} className="space-y-2.5">
                    <label className="sr-only" htmlFor="visitor-assistant-email">Email address</label>
                    <input
                      id="visitor-assistant-email"
                      type="email"
                      required
                      maxLength={200}
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="you@example.com"
                      className="h-10 w-full rounded-lg border border-[#cbd6e5] bg-white px-3 text-sm text-slate-900 outline-none placeholder:text-slate-500 focus:border-[#4779c9] focus:ring-2 focus:ring-[#00309C]/15"
                    />
                    <div className="sr-only" aria-hidden="true">
                      <label htmlFor="visitor-assistant-website">Leave this field empty</label>
                      <input id="visitor-assistant-website" type="text" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(event) => setHoneypot(event.target.value)} />
                    </div>
                    <label className="flex cursor-pointer items-start gap-2 text-[11px] leading-relaxed text-slate-600">
                      <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} className="mt-0.5 accent-[#00309C]" />
                      <span>I agree that ALO Labs may store this email and contact me about this request.</span>
                    </label>
                    {emailError && <p role="alert" className="text-[11px] text-amber-900">{emailError}</p>}
                    <div className="flex gap-2">
                      <Button type="submit" disabled={!consent || !email.trim() || followUpStatus === 'sending'} className="min-h-10 flex-1 bg-[#00309C] px-3 text-[11px] text-white hover:bg-[#00277d]">
                        {followUpStatus === 'sending' ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Mail size={14} aria-hidden="true" />}
                        Send follow-up request
                      </Button>
                      <Button type="button" onClick={skipFollowUp} className="min-h-10 border border-[#cbd6e5] bg-white px-3 text-[11px] text-slate-700 hover:bg-slate-50">
                        Skip
                      </Button>
                    </div>
                  </form>
                </>
              )}
              <div className="mt-3 flex items-center justify-between border-t border-[#e2e8f0] pt-3 text-[10px] text-slate-600">
                <span>You’re in control — email is never required.</span>
                <button type="button" onClick={closeConversation} className="font-semibold text-[#00309C] underline underline-offset-2 hover:text-[#FC5400]">Close</button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
