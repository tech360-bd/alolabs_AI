import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VisitorAssistantWidget } from '@/components/agentos/visitor-assistant-widget'

class MockSpeechSynthesisUtterance {
  lang = ''
  voice: SpeechSynthesisVoice | null = null
  constructor(public text: string) {}
}

const speech = {
  cancel: vi.fn(),
  speak: vi.fn(),
  getVoices: vi.fn(() => [] as SpeechSynthesisVoice[]),
}
const fetchMock = vi.fn()

function assistantReply(response = 'We build AI software and automation.') {
  return { ok: true, json: async () => ({ response }) }
}

describe('VisitorAssistantWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    window.localStorage.clear()
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: speech })
    vi.stubGlobal('SpeechSynthesisUtterance', MockSpeechSynthesisUtterance)
    fetchMock.mockResolvedValue(assistantReply())
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    window.sessionStorage.clear()
  })

  async function openAssistant() {
    fireEvent.click(await screen.findByRole('button', { name: 'Ask ALO AI' }))
    await screen.findByRole('dialog', { name: 'Ask ALO AI' })
  }

  async function sendOneMessage() {
    await openAssistant()
    const input = screen.getByLabelText('Write a message')
    fireEvent.change(input, { target: { value: 'What do you build?' } })
    fireEvent.submit(input.closest('form')!)
    await screen.findByText('We build AI software and automation.')
  }

  it('starts as a small launcher, opens only on click, and keeps text mode silent', async () => {
    render(<VisitorAssistantWidget />)
    expect(await screen.findByRole('button', { name: 'Ask ALO AI' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await sendOneMessage()
    expect(speech.speak).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/public/assistant', expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      signal: expect.any(AbortSignal),
    }))
    const requestOptions = fetchMock.mock.calls[0][1]
    const body = JSON.parse(requestOptions.body)
    expect(Object.keys(body).sort()).toEqual(['history', 'message', 'sessionId', 'turnId'])
    expect(requestOptions.headers).not.toHaveProperty('Authorization')
    expect(JSON.stringify(body)).not.toMatch(/api.?key|provider|companyId|userId|agentId/i)

    fireEvent.click(screen.getByRole('button', { name: 'End chat' }))
    expect(screen.getByText('Would you like an email follow-up?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument()
    expect(screen.getByText(/email is never required/i)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'visitor@example.com' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(screen.getByText('No email needed. Thanks for chatting.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(speech.speak).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Continue chat' }))
    fireEvent.click(screen.getByRole('button', { name: 'End chat' }))
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  })

  it('reads replies aloud only after the visitor explicitly turns voice replies on', async () => {
    render(<VisitorAssistantWidget />)
    await openAssistant()
    fireEvent.click(screen.getByRole('button', { name: 'Turn on voice replies' }))
    expect(screen.getByRole('button', { name: 'Turn off voice replies' })).toHaveAttribute('aria-pressed', 'true')
    const input = screen.getByLabelText('Write a message')
    fireEvent.change(input, { target: { value: 'What do you build?' } })
    fireEvent.submit(input.closest('form')!)
    await screen.findByText('We build AI software and automation.')

    expect(speech.speak).toHaveBeenCalledTimes(1)
    expect(speech.speak.mock.calls[0][0]).toBeInstanceOf(MockSpeechSynthesisUtterance)
  })

  it('offers post-chat email only after End chat and sends no transcript through the existing contact pipeline', async () => {
    fetchMock
      .mockResolvedValueOnce(assistantReply())
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, delivered: false }) })
    render(<VisitorAssistantWidget />)
    await sendOneMessage()
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'End chat' }))
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'visitor@example.com' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up request' }))
    await screen.findByText(/Your chat transcript was not sent/)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe('/api/public/contact')
    expect(fetchMock.mock.calls[1][1].credentials).toBe('omit')
    const contactBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(contactBody.email).toBe('visitor@example.com')
    expect(contactBody.consent).toBe(true)
    expect(contactBody.message).toBe('The visitor opted in to receive an email follow-up after using the public website assistant. No chat transcript was included.')
    expect(JSON.stringify(contactBody)).not.toContain('What do you build?')
  })

  it('remembers an explicit hide only for the current tab session', async () => {
    const firstRender = render(<VisitorAssistantWidget />)
    expect(await screen.findByRole('button', { name: 'Ask ALO AI' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide assistant for this tab' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ask ALO AI' })).not.toBeInTheDocument())
    expect(window.sessionStorage.getItem('alo-public-assistant-dismissed-for-tab')).toBe('1')
    expect(window.localStorage.getItem('alo-public-assistant-dismissed-for-tab')).toBeNull()
    firstRender.unmount()

    render(<VisitorAssistantWidget />)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ask ALO AI' })).not.toBeInTheDocument())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('clears an in-memory conversation when the panel closes and does not retain it in web storage', async () => {
    render(<VisitorAssistantWidget />)
    await sendOneMessage()
    fireEvent.click(screen.getByRole('button', { name: 'Close assistant' }))
    await waitFor(() => expect(screen.queryByText('What do you build?')).not.toBeInTheDocument())
    expect(window.sessionStorage.getItem('alo-public-assistant-transcript')).toBeNull()
    expect(window.localStorage.getItem('alo-public-assistant-transcript')).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask ALO AI' })).toBeInTheDocument()
  })
})
