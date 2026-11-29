import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mocks = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  portalFetch: vi.fn(),
  reload: vi.fn(),
}))

vi.mock('next/link', async () => {
  const ReactModule = await import('react')
  return { default: ({ href, children }: { href: string; children: React.ReactNode }) => ReactModule.createElement('a', { href }, children) }
})

vi.mock('@/components/portal/portal-primitives', async () => {
  const ReactModule = await import('react')
  return {
    ErrorBanner: ({ message }: { message: string }) => ReactModule.createElement('div', { role: 'alert' }, message),
    Pill: ({ children }: { children: React.ReactNode }) => ReactModule.createElement('span', null, children),
    PortalPageHero: ({ title, lead }: { title: string; lead: string }) => ReactModule.createElement('header', null, ReactModule.createElement('h1', null, title), ReactModule.createElement('p', null, lead)),
    SectionCard: ({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) => ReactModule.createElement('section', null, ReactModule.createElement('h2', null, title), description && ReactModule.createElement('p', null, description), children),
    StateList: ({ loading, error, isEmpty, emptyTitle, children }: { loading: boolean; error: string; isEmpty: boolean; emptyTitle: string; children: React.ReactNode }) => loading ? ReactModule.createElement('p', null, 'Loading') : error ? ReactModule.createElement('div', { role: 'alert' }, error) : isEmpty ? ReactModule.createElement('p', null, emptyTitle) : children,
    usePortalData: (path: string) => ({ data: mocks.data[path] ?? null, loading: false, error: '', reload: mocks.reload }),
    usePortalFetch: () => ({ portalFetch: mocks.portalFetch, portalDownload: vi.fn() }),
  }
})

import PortalIndustryPage from '@/app/portal/industry/page'

const initialData = {
  '/industry/templates': { templates: [{ slug: 'healthcare', name: 'Healthcare', segment: 'health-wellness', summary: 'Patient education and access.', version: 1, onboardingQuestions: [] }] },
  '/industry/recommendations': { profile: null, recommendations: [] },
  '/services': { services: [{ slug: 'website-design-development', name: 'Website design', category: 'Web', summary: 'Websites.' }] },
}

afterEach(cleanup)
beforeEach(() => {
  mocks.data = structuredClone(initialData)
  mocks.portalFetch.mockReset().mockResolvedValue({})
  mocks.reload.mockReset()
})

describe('client industry onboarding', () => {
  it('persists an industry profile and sends business goals and challenges to recommendations', async () => {
    const user = userEvent.setup()
    render(<PortalIndustryPage />)
    await user.selectOptions(screen.getByLabelText('Industry'), 'healthcare')
    await user.selectOptions(screen.getByLabelText('Business stage'), 'growing')
    await user.type(screen.getByLabelText(/Growth goals/), 'Increase patient appointments')
    await user.type(screen.getByLabelText(/Current challenges/), 'Low local visibility')
    await user.click(screen.getByRole('button', { name: /Save and get recommendations/ }))

    await waitFor(() => expect(mocks.portalFetch).toHaveBeenCalledWith('/industry/recommendations', expect.objectContaining({ method: 'POST' })))
    const payload = JSON.parse(mocks.portalFetch.mock.calls[0][1].body as string)
    expect(payload).toMatchObject({
      industrySlug: 'healthcare', businessStage: 'growing',
      goals: ['Increase patient appointments'], challenges: ['Low local visibility'],
    })
    expect(await screen.findByRole('status')).toHaveTextContent(/profile and recommendations have been saved/i)
    expect(mocks.reload).toHaveBeenCalled()
  })

  it('records a client decision against the persisted recommendation ID', async () => {
    mocks.data['/industry/recommendations'] = {
      profile: { industrySlug: 'healthcare', businessStage: 'established', goals: [], currentServices: [], challenges: [] },
      recommendations: [{ id: 'rec-tenant-scoped', score: 75, rationale: ['Matches selected industry.'], services: ['website-design-development'], status: 'suggested', templateVersion: 2, template: { slug: 'healthcare', name: 'Healthcare', segment: 'health-wellness', summary: 'Patient services.', version: 2 } }],
    }
    const user = userEvent.setup()
    render(<PortalIndustryPage />)
    expect(screen.getByRole('link', { name: 'Website design' })).toHaveAttribute('href', '/portal/services/website-design-development')
    await user.click(await screen.findByRole('button', { name: /Interested/ }))

    await waitFor(() => expect(mocks.portalFetch).toHaveBeenCalledWith('/industry/recommendations/rec-tenant-scoped', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ status: 'accepted' }) })))
    expect(mocks.reload).toHaveBeenCalled()
  })
})
