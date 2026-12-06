'use client'

import { apiFetch } from '@/lib/api-client'
import { useState, useEffect, useCallback } from 'react'
import {
  OctagonAlert,
  Power,
  WifiOff,
  ShieldOff,
  Lock,
  Ban,
  AlertTriangle,
  Loader2,
  ShieldCheck,
  ShieldAlert,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Separator } from '@/components/ui/separator'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { toast } from 'sonner'

interface EmergencyToggle {
  key: string
  label: string
  enabled: boolean
  updatedAt: string | null
}

interface GovernanceStatus {
  executionSuspended: boolean
  stateReliable: boolean
  capturedAt: string
  role: string
  message: string
}

interface ActivityEntry {
  id: string
  level: string
  message: string
  createdAt: string
}

const toggleIcons: Record<string, React.ElementType> = {
  emergency_stop_communication: WifiOff,
  emergency_stop_gpu: Power,
  emergency_disable_paid: Ban,
  emergency_readonly: Lock,
  emergency_revoke_sessions: ShieldOff,
  emergency_stop_queues: AlertTriangle,
  emergency_block_apikeys: ShieldOff,
  emergency_global_stop: OctagonAlert,
}

const toggleDescriptions: Record<string, string> = {
  emergency_stop_communication: 'Blocks outbound email, social publishing, WhatsApp, SMS and voice dialling',
  emergency_stop_gpu: 'Cancels queued and running GPU-class jobs and refuses new ones',
  emergency_disable_paid: 'Blocks paid AI providers and paid tool calls (local and verified-free only)',
  emergency_readonly: 'Refuses every state-changing request; reads continue',
  emergency_revoke_sessions: 'Revokes every active session now; everyone must sign in again',
  emergency_stop_queues: 'Stops workers from claiming jobs and cancels queued and running jobs',
  emergency_block_apikeys: 'Blocks all API keys at sign-in time (keys are not deleted)',
  emergency_global_stop: 'Stops all execution, queues and inference, and cancels running jobs',
}

const MIN_LIFT_REASON_LENGTH = 8

export default function EmergencyPanel() {
  const [toggles, setToggles] = useState<EmergencyToggle[]>([])
  const [activity, setActivity] = useState<ActivityEntry[]>([])
  const [governance, setGovernance] = useState<GovernanceStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [toggling, setToggling] = useState<string | null>(null)
  const [confirmGlobal, setConfirmGlobal] = useState(false)
  // `null` = the dialog is confirming "activate all"; otherwise it is confirming
  // the lift of one control (its key) or of every control ('all').
  const [pendingLift, setPendingLift] = useState<string | null>(null)
  const [liftReason, setLiftReason] = useState('')

  const fetchData = useCallback(async () => {
    try {
      const [res, govRes] = await Promise.all([
        apiFetch('/api/emergency'),
        apiFetch('/api/governance/status'),
      ])
      const data = await res.json()
      setToggles(data.toggles || [])
      setActivity(data.activity || [])
      if (govRes.ok) {
        setGovernance(await govRes.json())
      }
    } catch {
      toast.error('Error', { description: 'Failed to load emergency state' })
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    fetchData()
    const interval = setInterval(fetchData, 10000)
    return () => clearInterval(interval)
  }, [fetchData])

  const applyChange = async (action: string, enabled: boolean, reason?: string) => {
    setToggling(action === 'all' ? 'emergency_global_stop' : action)
    try {
      const res = await apiFetch('/api/emergency', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, enabled, ...(reason ? { reason } : {}) }),
      })
      const data = await res.json().catch(() => ({} as { error?: string }))
      if (!res.ok) {
        toast.error('Emergency control unchanged', {
          description: data.error ?? `Request refused (${res.status})`,
        })
        return
      }
      if (enabled) {
        toast.error(action === 'all' ? 'GLOBAL EMERGENCY ACTIVATED' : 'Activated', {
          description:
            action === 'all'
              ? 'All emergency measures are now active'
              : `${toggleDescriptions[action]?.slice(0, 60) || action} has been enabled`,
        })
      } else {
        toast.success(action === 'all' ? 'All Emergencies Cleared' : 'Deactivated', {
          description:
            action === 'all'
              ? 'System returned to normal operation'
              : `${toggleDescriptions[action]?.slice(0, 60) || action} has been disabled`,
        })
      }
      fetchData()
    } catch {
      toast.error('Error', { description: 'Failed to toggle' })
    } finally {
      setToggling(null)
    }
  }

  const handleToggle = (key: string, enabled: boolean) => {
    if (!enabled) {
      // Lifting is the dangerous direction: it needs a confirmation and a
      // recorded reason, exactly like the server requires.
      setPendingLift(key)
      setLiftReason('')
      setConfirmGlobal(true)
      return
    }
    void applyChange(key, true)
  }

  const openGlobalDialog = () => {
    setPendingLift(globalEnabled ? 'all' : null)
    setLiftReason('')
    setConfirmGlobal(true)
  }

  const handleDialogConfirm = () => {
    setConfirmGlobal(false)
    if (pendingLift === null) {
      // One server-side call engages every control in the right order.
      void applyChange('all', true)
      return
    }
    void applyChange(pendingLift, false, liftReason.trim())
  }

  const globalEnabled = toggles.find((t) => t.key === 'emergency_global_stop')?.enabled ?? false
  const activeCount = toggles.filter((t) => t.enabled).length

  if (loading) {
    return (
      <div className="space-y-6 p-6">
        <Skeleton className="h-20 w-full rounded-xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-32 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      {/* Header */}
      <div>
        <h2 className="text-2xl font-bold text-[#1E293B]">Emergency Controls</h2>
        <p className="text-sm text-[#64748B] mt-1">Critical system controls for emergency situations. Use with extreme caution.</p>
      </div>

      {/* Enforcement status: these switches are only trustworthy if the engine
          can actually read them. When it cannot, high-impact actions are denied. */}
      <Card className={governance && !governance.stateReliable ? 'border-amber-300 bg-amber-50/40' : 'border-[#E2E8F0]'}>
        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className={`rounded-xl p-2 ${governance?.stateReliable ? 'bg-emerald-50' : 'bg-amber-100'}`}>
              {governance?.stateReliable
                ? <ShieldCheck className="h-6 w-6 text-emerald-600" />
                : <ShieldAlert className="h-6 w-6 text-amber-600" />}
            </div>
            <div>
              <p className="text-sm font-semibold text-[#172033]">
                {governance === null
                  ? 'Governance status unavailable'
                  : governance.stateReliable
                    ? 'Enforcement active'
                    : 'Enforcement degraded — high-risk actions blocked'}
              </p>
              <p className="text-xs text-[#667085]">
                {governance?.message ?? 'The central policy engine could not be reached from this panel.'}
                {' '}Publishing, outbound email, production deploys and database restores require a bound, single-use approval.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {governance?.executionSuspended && <Badge variant="destructive">Execution suspended</Badge>}
            <Badge variant="outline">{governance?.stateReliable ? 'Policy engine: live' : 'Policy engine: unverified'}</Badge>
            {governance?.capturedAt && (
              <span className="text-[11px] text-[#667085]">
                checked {new Date(governance.capturedAt).toLocaleTimeString()}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Global Emergency Button */}
      <Card className={`border-2 ${globalEnabled ? 'border-red-500 bg-red-50/50' : 'border-[#E2E8F0]'}`}>
        <CardContent className="p-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className={`p-3 rounded-xl ${globalEnabled ? 'bg-red-500' : 'bg-red-100'}`}>
                <OctagonAlert className={`w-8 h-8 ${globalEnabled ? 'text-white' : 'text-red-600'}`} />
              </div>
              <div>
                <h3 className="text-xl font-bold text-red-600">GLOBAL EMERGENCY STOP</h3>
                <p className="text-sm text-[#64748B]">
                  {globalEnabled ? 'All emergency measures are ACTIVE' : `${activeCount} of 8 measures active`}
                </p>
              </div>
            </div>
            <Button
              size="lg"
              variant={globalEnabled ? 'outline' : 'destructive'}
              className="min-w-[200px] text-base font-bold"
              onClick={openGlobalDialog}
              disabled={toggling === 'emergency_global_stop'}
            >
              {toggling === 'emergency_global_stop' ? (
                <Loader2 className="w-5 h-5 mr-2 animate-spin" />
              ) : globalEnabled ? (
                'DEACTIVATE ALL'
              ) : (
                <>
                  <OctagonAlert className="w-5 h-5 mr-2" />
                  ACTIVATE ALL
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Toggle Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {toggles
          .filter((t) => t.key !== 'emergency_global_stop')
          .map((toggle) => {
            const Icon = toggleIcons[toggle.key] || AlertTriangle
            const isToggling = toggling === toggle.key
            return (
              <Card
                key={toggle.key}
                className={`transition-all duration-200 ${
                  toggle.enabled
                    ? 'border-red-300 bg-red-50/30 shadow-sm'
                    : 'border-[#E2E8F0] hover:border-[#CBD5E1]'
                }`}
              >
                <CardHeader className="p-4 pb-2">
                  <div className="flex items-start justify-between">
                    <div className={`p-2 rounded-lg ${toggle.enabled ? 'bg-red-100' : 'bg-gray-100'}`}>
                      <Icon className={`w-5 h-5 ${toggle.enabled ? 'text-red-600' : 'text-[#64748B]'}`} />
                    </div>
                    <Switch
                      checked={toggle.enabled}
                      disabled={isToggling}
                      onCheckedChange={(checked) => handleToggle(toggle.key, checked)}
                      className="data-[state=checked]:bg-red-500"
                    />
                  </div>
                  <CardTitle className="text-sm font-semibold mt-2 text-[#1E293B] leading-tight">
                    {toggle.label}
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-4 pt-0">
                  <p className="text-xs text-[#94A3B8] leading-relaxed mb-2">
                    {toggleDescriptions[toggle.key] || 'Emergency control'}
                  </p>
                  <div className="flex items-center justify-between">
                    <Badge variant={toggle.enabled ? 'destructive' : 'secondary'} className="text-[10px]">
                      {toggle.enabled ? 'ACTIVE' : 'INACTIVE'}
                    </Badge>
                    {isToggling && <Loader2 className="w-3 h-3 animate-spin text-[#94A3B8]" />}
                  </div>
                  {toggle.updatedAt && (
                    <p className="text-[10px] text-[#CBD5E1] mt-2">
                      Last: {new Date(toggle.updatedAt).toLocaleString()}
                    </p>
                  )}
                </CardContent>
              </Card>
            )
          })}
      </div>

      {/* Activity Log */}
      <Card className="border-[#E2E8F0]">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-base font-semibold text-[#1E293B]">Emergency Activity Log</CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0">
          {activity.length === 0 ? (
            <p className="text-sm text-[#94A3B8] py-4 text-center">No emergency activity recorded</p>
          ) : (
            <ScrollArea className="max-h-96">
              <div className="space-y-2">
                {activity.map((entry) => (
                  <div key={entry.id} className="flex items-start gap-3 py-2 border-b border-[#F1F5F9] last:border-0">
                    <Badge
                      variant={entry.level === 'error' ? 'destructive' : 'secondary'}
                      className="text-[10px] mt-0.5 flex-shrink-0"
                    >
                      {entry.level.toUpperCase()}
                    </Badge>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-[#1E293B] break-words">{entry.message}</p>
                      <p className="text-[10px] text-[#CBD5E1] mt-0.5">
                        {new Date(entry.createdAt).toLocaleString()}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
        </CardContent>
      </Card>

      {/* Confirmation Dialog: activate all, or lift one / all controls */}
      <AlertDialog open={confirmGlobal} onOpenChange={setConfirmGlobal}>
        <AlertDialogContent className="border-red-200">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-red-600 flex items-center gap-2">
              <OctagonAlert className="w-6 h-6" />
              {pendingLift === null
                ? 'Activate Global Emergency Stop'
                : pendingLift === 'all'
                  ? 'Deactivate All Emergency Measures'
                  : 'Deactivate Emergency Measure'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingLift === null
                ? 'This activates ALL 8 emergency measures in one server-side action: execution, queues and inference stop, queued and running jobs are cancelled, outbound communication, paid providers and API keys are blocked, and every session is revoked. This is a CRITICAL action.'
                : pendingLift === 'all'
                  ? 'This lifts every emergency measure and returns the system to normal operation. Cancelled jobs and revoked sessions are not restored.'
                  : `${toggleDescriptions[pendingLift] ?? pendingLift} will be lifted.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pendingLift !== null && (
            <div className="space-y-2">
              <label htmlFor="emergency-lift-reason" className="text-sm font-medium text-[#172033]">
                Reason for lifting (recorded in the audit trail)
              </label>
              <textarea
                id="emergency-lift-reason"
                value={liftReason}
                onChange={(event) => setLiftReason(event.target.value)}
                rows={3}
                placeholder="e.g. Incident INC-204 resolved; outbound channels verified safe"
                className="w-full rounded-md border border-[#CBD5E1] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
              />
              <p className="text-xs text-[#64748B]">
                At least {MIN_LIFT_REASON_LENGTH} characters. The server refuses a lift without one.
              </p>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDialogConfirm}
              disabled={pendingLift !== null && liftReason.trim().length < MIN_LIFT_REASON_LENGTH}
              className={pendingLift === null ? 'bg-red-600 hover:bg-red-700' : ''}
            >
              {pendingLift === null ? 'Yes, Activate All' : pendingLift === 'all' ? 'Deactivate All' : 'Deactivate'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}