'use client'

/** Client onboarding and recommendation review; every saved decision uses the tenant-bound portal API. */
import * as React from 'react'
import Link from 'next/link'
import { ArrowRight, Check, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { BRAND } from '@/lib/brand/tokens'
import { ErrorBanner, Pill, PortalPageHero, SectionCard, StateList, usePortalData, usePortalFetch } from '@/components/portal/portal-primitives'

interface Template { slug: string; name: string; segment: string; summary: string; version: number; onboardingQuestions: string[] }
interface Service { slug: string; name: string; category: string; summary: string }
interface Profile { industrySlug: string; businessStage: string; goals: string[]; currentServices: string[]; challenges: string[] }
interface Recommendation {
  id: string; score: number; rationale: string[]; services: string[]; status: string; templateVersion?: number
  slug?: string; name?: string; segment?: string
  template?: { slug: string; name: string; segment: string; summary: string; version: number }
}

function asLines(value: string): string[] {
  return [...new Set(value.split(/[\n,;]/).map((item) => item.trim()).filter(Boolean))].slice(0, 10)
}

export default function PortalIndustryPage() {
  const { data: catalog, loading: catalogLoading, error: catalogError, reload: reloadCatalog } = usePortalData<{ templates: Template[] }>('/industry/templates')
  const { data: saved, loading: savedLoading, error: savedError, reload: reloadSaved } = usePortalData<{ profile: Profile | null; recommendations: Recommendation[] }>('/industry/recommendations')
  const { data: serviceData } = usePortalData<{ services: Service[] }>('/services')
  const { portalFetch } = usePortalFetch()
  const [industrySlug, setIndustrySlug] = React.useState('')
  const [businessStage, setBusinessStage] = React.useState('established')
  const [goals, setGoals] = React.useState('')
  const [challenges, setChallenges] = React.useState('')
  const [currentServices, setCurrentServices] = React.useState<string[]>([])
  const [saving, setSaving] = React.useState(false)
  const [pendingDecision, setPendingDecision] = React.useState('')
  const [actionError, setActionError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const hydrated = React.useRef(false)

  React.useEffect(() => {
    const profile = saved?.profile
    if (!profile || hydrated.current) return
    setIndustrySlug(profile.industrySlug)
    setBusinessStage(profile.businessStage)
    setGoals(profile.goals.join('\n'))
    setChallenges(profile.challenges.join('\n'))
    setCurrentServices(profile.currentServices)
    hydrated.current = true
  }, [saved?.profile])

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSaving(true)
    setActionError('')
    setNotice('')
    try {
      await portalFetch('/industry/recommendations', {
        method: 'POST',
        body: JSON.stringify({ industrySlug, businessStage, goals: asLines(goals), challenges: asLines(challenges), currentServices }),
      })
      reloadSaved()
      setNotice('Your profile and recommendations have been saved. Scores explain how the inputs influenced each match.')
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not save your profile.')
    } finally {
      setSaving(false)
    }
  }

  const decide = async (recommendation: Recommendation, status: 'accepted' | 'dismissed') => {
    setPendingDecision(recommendation.id)
    setActionError('')
    try {
      await portalFetch(`/industry/recommendations/${encodeURIComponent(recommendation.id)}`, {
        method: 'PATCH', body: JSON.stringify({ status }),
      })
      reloadSaved()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not save that decision.')
    } finally {
      setPendingDecision('')
    }
  }

  const templates = catalog?.templates ?? []
  const services = serviceData?.services ?? []
  const recommendations = saved?.recommendations ?? []
  const selected = templates.find((template) => template.slug === industrySlug)
  const initialLoading = catalogLoading || savedLoading
  const loadError = catalogError || savedError

  return (
    <>
      <PortalPageHero
        eyebrow="Business fit"
        title="Build a growth plan around your industry"
        lead="Tell us what your business is working toward. We save your profile and show service matches with the evidence behind each recommendation. Nothing is purchased or published automatically."
      />
      <StateList loading={initialLoading} error={loadError} isEmpty={templates.length === 0} onRetry={() => { reloadCatalog(); reloadSaved() }} emptyTitle="Industry profiles are not available" emptyHint="Please try again later or contact support.">
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
          <SectionCard title="Your business profile" description="Used only to create recommendations for your own client account.">
            <form className="space-y-5" onSubmit={(event) => void submit(event)}>
              <label className="block text-[13px] font-semibold" style={{ color: BRAND.ink }}>
                Industry
                <select required value={industrySlug} onChange={(event) => setIndustrySlug(event.target.value)} className="mt-1.5 block w-full rounded-md border px-3 py-2 text-sm font-normal" style={{ borderColor: BRAND.grayLine }}>
                  <option value="">Choose your industry</option>
                  {templates.map((template) => <option key={template.slug} value={template.slug}>{template.name}</option>)}
                </select>
              </label>
              {selected && <p className="-mt-3 text-[12px] leading-relaxed" style={{ color: BRAND.gray }}>{selected.summary}</p>}
              <label className="block text-[13px] font-semibold" style={{ color: BRAND.ink }}>
                Business stage
                <select value={businessStage} onChange={(event) => setBusinessStage(event.target.value)} className="mt-1.5 block w-full rounded-md border px-3 py-2 text-sm font-normal" style={{ borderColor: BRAND.grayLine }}>
                  <option value="starting">Starting</option><option value="growing">Growing</option><option value="established">Established</option><option value="transforming">Transforming</option>
                </select>
              </label>
              <label className="block text-[13px] font-semibold" style={{ color: BRAND.ink }}>
                Growth goals <span className="font-normal" style={{ color: BRAND.gray }}>(one per line)</span>
                <Textarea value={goals} onChange={(event) => setGoals(event.target.value)} maxLength={1200} placeholder="For example: grow qualified local enquiries" className="mt-1.5 min-h-24 text-sm" />
              </label>
              <label className="block text-[13px] font-semibold" style={{ color: BRAND.ink }}>
                Current challenges <span className="font-normal" style={{ color: BRAND.gray }}>(one per line)</span>
                <Textarea value={challenges} onChange={(event) => setChallenges(event.target.value)} maxLength={1200} placeholder="For example: low repeat purchase rate" className="mt-1.5 min-h-24 text-sm" />
              </label>
              <fieldset>
                <legend className="text-[13px] font-semibold" style={{ color: BRAND.ink }}>Services you currently use</legend>
                <p className="mb-2 text-[12px]" style={{ color: BRAND.gray }}>Optional. Helps us explain how a recommendation could build on your current setup.</p>
                <div className="grid max-h-52 gap-2 overflow-auto rounded-md border p-3 sm:grid-cols-2" style={{ borderColor: BRAND.grayLine }}>
                  {services.map((service) => <label key={service.slug} className="flex items-start gap-2 text-[12px]" style={{ color: BRAND.ink }}>
                    <input type="checkbox" checked={currentServices.includes(service.slug)} onChange={(event) => setCurrentServices((values) => event.target.checked ? [...values, service.slug] : values.filter((value) => value !== service.slug))} />
                    <span>{service.name}</span>
                  </label>)}
                </div>
              </fieldset>
              {actionError && <ErrorBanner message={actionError} />}
              {notice && <p role="status" className="rounded-md px-3 py-2 text-[13px]" style={{ color: BRAND.blue, background: BRAND.tint }}>{notice}</p>}
              <Button type="submit" disabled={!industrySlug || saving} className="gap-2" style={{ background: BRAND.blue, color: '#FFFFFF' }}>
                <Sparkles className="size-4" />{saving ? 'Saving profile…' : 'Save and get recommendations'}
              </Button>
            </form>
          </SectionCard>

          <SectionCard title="Recommended next steps" description="Evidence-based suggestions, not an automatic order or service activation.">
            {recommendations.length === 0 ? <div className="rounded-md border border-dashed p-6 text-center" style={{ borderColor: BRAND.grayLine }}>
              <Sparkles className="mx-auto size-6" style={{ color: BRAND.orange }} />
              <p className="mt-3 text-sm font-semibold" style={{ color: BRAND.ink }}>Recommendations will appear here</p>
              <p className="mt-1 text-[12px]" style={{ color: BRAND.gray }}>Save your industry, goals and challenges to see a ranked, explained set of matches.</p>
            </div> : <div className="space-y-3">
              {recommendations.map((recommendation) => {
                const template = recommendation.template
                const name = template?.name ?? recommendation.name ?? 'Industry template'
                const slug = template?.slug ?? recommendation.slug ?? ''
                const suggestedServices = recommendation.services.map((serviceSlug) => ({ slug: serviceSlug, name: services.find((service) => service.slug === serviceSlug)?.name ?? serviceSlug }))
                return <article key={recommendation.id} className="rounded-md border p-4" style={{ borderColor: BRAND.grayLine, background: '#FFFFFF' }}>
                  <div className="flex items-start justify-between gap-3">
                    <div><Pill>{template?.segment ?? recommendation.segment ?? 'Suggested'}</Pill><h3 className="mt-2 text-sm font-semibold" style={{ color: BRAND.blue }}>{name}</h3></div>
                    <span className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold" style={{ color: BRAND.blue, background: BRAND.tint }}>{recommendation.score}/100</span>
                  </div>
                  <p className="mt-1 text-[11px]" style={{ color: BRAND.gray }}>{slug} · template v{recommendation.templateVersion ?? template?.version ?? 1}</p>
                  <ul className="mt-3 space-y-1.5">{recommendation.rationale.map((reason, index) => <li key={`${index}-${reason}`} className="flex gap-2 text-[12px] leading-relaxed" style={{ color: BRAND.ink }}><ArrowRight className="mt-0.5 size-3.5 shrink-0" style={{ color: BRAND.orange }} />{reason}</li>)}</ul>
                  {suggestedServices.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-1 text-[11px]" style={{ color: BRAND.gray }}><span>Explore services:</span>{suggestedServices.map((service) => <Link key={`${recommendation.id}-${service.slug}`} href={`/portal/services/${encodeURIComponent(service.slug)}`} className="underline underline-offset-2" style={{ color: BRAND.blue }}>{service.name}</Link>)}</div>}
                  {recommendation.status === 'suggested' ? <div className="mt-4 flex gap-2">
                    <Button size="sm" disabled={pendingDecision === recommendation.id} onClick={() => void decide(recommendation, 'accepted')} className="gap-1" style={{ background: BRAND.blue, color: '#FFFFFF' }}><Check className="size-3.5" />Interested</Button>
                    <Button size="sm" variant="outline" disabled={pendingDecision === recommendation.id} onClick={() => void decide(recommendation, 'dismissed')} className="gap-1"><X className="size-3.5" />Not for now</Button>
                  </div> : <p className="mt-3 text-[11px] font-medium" style={{ color: BRAND.gray }}>Decision saved: {recommendation.status}</p>}
                </article>
              })}
            </div>}
          </SectionCard>
        </div>
      </StateList>
    </>
  )
}
