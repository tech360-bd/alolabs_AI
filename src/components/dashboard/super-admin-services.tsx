'use client'

/**
 * Super Admin "Add Anything" — service registry manager (client UI).
 *
 * Talks only to /api/super-admin/services (super_admin gate at the API layer,
 * re-checked per request). A failure never leaves the page in a lying state:
 * errors are shown, the list is re-fetched after every mutation.
 */

import { useCallback, useEffect, useState } from 'react'

const CATEGORIES = [
  'crm', 'messaging', 'content', 'media', 'telephony', 'automation', 'gateway',
  'ai-chat', 'coding-agent', 'deploy', 'cms', 'nocode', 'workflow', 'storage',
  'analytics', 'other',
] as const

const KINDS = ['self-hosted-stack', 'integration', 'connector', 'internal-service', 'custom'] as const

const LICENSE_CLASSES = [
  'permissive', 'weak-copyleft', 'strong-copyleft-network', 'strong-copyleft-process',
  'source-available', 'custom-model-license', 'proprietary',
] as const

const STRATEGIES = ['REUSE', 'API_INTEGRATE', 'LEARN'] as const

const STATUSES = ['pending', 'active', 'disabled'] as const

interface ServiceEntry {
  id: string
  slug: string
  displayName: string
  category: string
  kind: string
  baseUrl: string | null
  licenseSpdx: string | null
  licenseClass: string
  strategy: string
  status: string
  credentialRef: string | null
  notes: string | null
}

interface FormState {
  slug: string
  displayName: string
  category: string
  kind: string
  baseUrl: string
  licenseSpdx: string
  licenseClass: string
  strategy: string
  credentialRef: string
  notes: string
  metadataJson: string
}

const EMPTY_FORM: FormState = {
  slug: '',
  displayName: '',
  category: 'other',
  kind: 'self-hosted-stack',
  baseUrl: '',
  licenseSpdx: '',
  licenseClass: 'permissive',
  strategy: 'REUSE',
  credentialRef: '',
  notes: '',
  metadataJson: '',
}

export default function SuperAdminServicesManager({ initialRole }: { initialRole: string }) {
  const [entries, setEntries] = useState<ServiceEntry[]>([])
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/super-admin/services', { credentials: 'same-origin' })
      if (!res.ok) {
        setError(`Failed to load registry (${res.status})`)
        return
      }
      const data = (await res.json()) as { entries: ServiceEntry[] }
      setEntries(data.entries ?? [])
      setError(null)
    } catch {
      setError('Network error while loading registry')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setErrors([])
    setNotice(null)
    try {
      const payload: Record<string, string> = {}
      for (const [key, value] of Object.entries(form)) {
        if (value.trim() !== '') payload[key] = value.trim()
      }
      const res = await fetch('/api/super-admin/services', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as { errors?: string[]; error?: string; created?: boolean }
      if (!res.ok) {
        setErrors(data.errors ?? [data.error ?? `Request failed (${res.status})`])
        return
      }
      setNotice(data.created ? `Added "${form.displayName}".` : `Updated existing entry "${form.displayName}".`)
      setForm(EMPTY_FORM)
      await refresh()
    } catch {
      setErrors(['Network error while submitting'])
    } finally {
      setBusy(false)
    }
  }

  const toggleStatus = async (entry: ServiceEntry) => {
    const next = entry.status === 'active' ? 'disabled' : 'active'
    setBusy(true)
    setNotice(null)
    setErrors([])
    try {
      const res = await fetch(`/api/super-admin/services/${encodeURIComponent(entry.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ status: next }),
      })
      if (!res.ok) {
        const data = (await res.json()) as { errors?: string[]; error?: string }
        setErrors(data.errors ?? [data.error ?? `Update failed (${res.status})`])
        return
      }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const remove = async (entry: ServiceEntry) => {
    setBusy(true)
    setNotice(null)
    setErrors([])
    try {
      const res = await fetch(`/api/super-admin/services/${encodeURIComponent(entry.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      })
      if (!res.ok) {
        const data = (await res.json()) as { errors?: string[]; error?: string }
        setErrors(data.errors ?? [data.error ?? `Delete failed (${res.status})`])
        return
      }
      setNotice(`Deleted "${entry.slug}".`)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const field = 'w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900'
  const label = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-600'

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <h1 className="mb-1 text-2xl font-bold text-gray-900">Super Admin — Add Anything</h1>
      <p className="mb-6 text-sm text-gray-600">
        Register any external or self-hosted system (role: {initialRole}). License compliance is
        enforced at registration: AVOID is rejected, REUSE only for permissive/weak-copyleft.
        Credentials are never stored here — keep them in the secret manager and store only a
        reference.
      </p>

      {error && <p className="mb-4 rounded bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {notice && <p className="mb-4 rounded bg-green-50 px-4 py-2 text-sm text-green-700">{notice}</p>}
      {errors.length > 0 && (
        <ul className="mb-4 rounded bg-red-50 px-4 py-2 text-sm text-red-700">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}

      <form onSubmit={submit} className="mb-10 grid grid-cols-1 gap-4 rounded-lg border border-gray-200 p-4 md:grid-cols-2">
        <div>
          <label className={label} htmlFor="sa-slug">Slug (unique id)</label>
          <input id="sa-slug" className={field} value={form.slug}
            onChange={(e) => setForm({ ...form, slug: e.target.value })}
            placeholder="my-selfhosted-im" required minLength={3} maxLength={80} />
        </div>
        <div>
          <label className={label} htmlFor="sa-name">Display name</label>
          <input id="sa-name" className={field} value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.target.value })}
            placeholder="My self-hosted IM" required maxLength={120} />
        </div>
        <div>
          <label className={label} htmlFor="sa-category">Category</label>
          <select id="sa-category" className={field} value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="sa-kind">Kind</label>
          <select id="sa-kind" className={field} value={form.kind}
            onChange={(e) => setForm({ ...form, kind: e.target.value })}>
            {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="sa-url">Base URL (optional)</label>
          <input id="sa-url" className={field} value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            placeholder="http://litellm:4000" />
        </div>
        <div>
          <label className={label} htmlFor="sa-spdx">License SPDX (optional)</label>
          <input id="sa-spdx" className={field} value={form.licenseSpdx}
            onChange={(e) => setForm({ ...form, licenseSpdx: e.target.value })}
            placeholder="MIT" maxLength={80} />
        </div>
        <div>
          <label className={label} htmlFor="sa-license">License class</label>
          <select id="sa-license" className={field} value={form.licenseClass}
            onChange={(e) => setForm({ ...form, licenseClass: e.target.value })}>
            {LICENSE_CLASSES.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="sa-strategy">Integration strategy</label>
          <select id="sa-strategy" className={field} value={form.strategy}
            onChange={(e) => setForm({ ...form, strategy: e.target.value })}>
            {STRATEGIES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="sa-cred">Credential reference (optional, never a raw secret)</label>
          <input id="sa-cred" className={field} value={form.credentialRef}
            onChange={(e) => setForm({ ...form, credentialRef: e.target.value })}
            placeholder="secret-manager:mirrorfly-replacement-im" maxLength={200} />
        </div>
        <div>
          <label className={label} htmlFor="sa-notes">Notes (optional)</label>
          <input id="sa-notes" className={field} value={form.notes}
            onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={4000} />
        </div>
        <div className="md:col-span-2">
          <label className={label} htmlFor="sa-meta">Metadata JSON (optional object)</label>
          <textarea id="sa-meta" className={`${field} font-mono`} rows={2} value={form.metadataJson}
            onChange={(e) => setForm({ ...form, metadataJson: e.target.value })}
            placeholder='{"composeProfile": "messaging"}' />
        </div>
        <div className="md:col-span-2">
          <button type="submit" disabled={busy}
            className="rounded bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
            {busy ? 'Working…' : 'Add / update service entry'}
          </button>
        </div>
      </form>

      <h2 className="mb-3 text-lg font-semibold text-gray-900">Registered services ({entries.length})</h2>
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-gray-500">No services registered yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-3 py-2 text-left font-semibold text-gray-700">Slug</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-700">Name</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-700">Category</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-700">License</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-700">Strategy</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-700">Status</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-700">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="px-3 py-2 font-mono text-xs text-gray-800">{entry.slug}</td>
                  <td className="px-3 py-2 text-gray-800">{entry.displayName}</td>
                  <td className="px-3 py-2 text-gray-600">{entry.category}</td>
                  <td className="px-3 py-2 text-xs text-gray-600">
                    {entry.licenseSpdx ?? '—'} ({entry.licenseClass})
                  </td>
                  <td className="px-3 py-2 text-xs text-gray-600">{entry.strategy}</td>
                  <td className="px-3 py-2">
                    <span className={
                      entry.status === 'active'
                        ? 'rounded bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-700'
                        : entry.status === 'disabled'
                          ? 'rounded bg-gray-200 px-2 py-0.5 text-xs font-semibold text-gray-600'
                          : 'rounded bg-yellow-100 px-2 py-0.5 text-xs font-semibold text-yellow-700'
                    }>
                      {entry.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void toggleStatus(entry)}
                        className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                        {entry.status === 'active' ? 'Disable' : 'Activate'}
                      </button>
                      <button type="button" disabled={busy} onClick={() => void remove(entry)}
                        className="rounded border border-red-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50">
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
