'use client';

/**
 * Technology Innovation Studio — Super Admin panel.
 *
 * One shared engineering lifecycle for Reference-Based Engineering and
 * Original Innovation. This panel is an additive view inside the existing
 * dashboard; it does not create a second workforce, AgentOS, approval center
 * or deployment system. All privileged operations are re-authorized by the
 * API on every request.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertCircle,
  CheckCircle2,
  FlaskConical,
  GitBranch,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Users,
  Workflow,
  XCircle,
} from 'lucide-react';

interface ProjectSummary {
  id: string;
  name: string;
  slug: string;
  mode: string;
  status: string;
  currentPhase: string;
  objective: string;
  referenceUrl: string | null;
  repositoryUrl: string | null;
  latestCommitSha: string | null;
  releaseStatus: string;
  assignmentCount: number;
  taskCount: number;
  completedTaskCount: number;
  openTaskCount: number;
  candidateCount: number;
  updatedAt: string;
}

interface Assignment {
  id: string;
  agentId: string;
  role: string;
  status: string;
  selectionReason: string | null;
}

interface EligibleAgent {
  id: string;
  agentId: string;
  name: string;
  departmentName: string;
  role: string;
  status: string;
  employeeStatus: string | null;
  assignable: boolean;
  assignmentStatus: string;
  reason: string | null;
}

interface StudioTask {
  id: string;
  title: string;
  description: string | null;
  phase: string;
  status: string;
  progress: number;
  assignmentId: string | null;
  blockedReason: string | null;
}

interface Workspace {
  id: string;
  path: string;
  branchName: string;
  status: string;
  sandboxMode: string;
  networkPolicy: string;
  executionLogJson: string;
  createdAt: string;
}

interface StudioRun {
  id: string;
  runType: string;
  status: string;
  command: string | null;
  summary: string | null;
  exitCode: number | null;
  artifactId: string | null;
  createdAt: string;
}

interface Candidate {
  id: string;
  version: string;
  commitSha: string;
  artifactId: string;
  artifactChecksum: string;
  status: string;
  stagingStatus: string;
  stagingUrl: string | null;
  deploymentTarget: string;
  planHash: string;
}

interface StudioApproval {
  id: string;
  candidateId: string;
  status: string;
  commitSha: string;
  artifactId: string;
  artifactChecksum: string;
  deploymentTarget: string;
  bindingHash: string;
  bindingCurrent?: boolean;
  expiresAt: string | null;
  createdAt: string;
}

interface StudioEvent {
  id: string;
  type: string;
  summary: string;
  createdAt: string;
}

interface ProjectDetail {
  project: ProjectSummary & { referenceNotes?: string | null; defaultBranch?: string };
  assignments: Assignment[];
  conversations: Array<{ id: string; title: string; agentId: string | null; status: string }>;
  tasks: StudioTask[];
  workspaces: Workspace[];
  runs: StudioRun[];
  candidates: Candidate[];
  approvals: StudioApproval[];
  events: StudioEvent[];
}

const LIFECYCLE = [
  'intake',
  'reference_analysis',
  'discovery',
  'architecture',
  'planning',
  'implementation',
  'verification',
  'staging',
  'release_candidate',
  'approval',
  'approved_pending_deployment',
  'released',
];

const STATUS_VARIANT: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  passed: 'default',
  completed: 'default',
  approved: 'default',
  healthy: 'default',
  operational: 'default',
  failed: 'destructive',
  rejected: 'destructive',
  blocked: 'destructive',
  invalidated: 'destructive',
  pending: 'secondary',
  configured: 'secondary',
  queued: 'secondary',
  running: 'secondary',
  not_verified: 'outline',
};

function statusBadge(status: string) {
  return <Badge variant={STATUS_VARIANT[status] ?? 'outline'}>{status.replace(/_/g, ' ')}</Badge>;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errors = Array.isArray((data as { errors?: string[] }).errors)
      ? ` — ${(data as { errors: string[] }).errors.join('; ')}`
      : '';
    throw new Error(`${(data as { error?: string }).error ?? `Request failed (${response.status})`}${errors}`);
  }
  return data as T;
}

export default function TechnologyInnovationStudio() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [agents, setAgents] = useState<EligibleAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshProjects = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ projects: ProjectSummary[] }>('/api/super-admin/technology-studio/projects');
      setProjects(data.projects);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load projects');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshDetail = useCallback(async (id: string) => {
    try {
      const data = await api<{ data: ProjectDetail }>(
        `/api/super-admin/technology-studio/projects/${encodeURIComponent(id)}`,
      );
      setDetail(data.data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load project');
    }
  }, []);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  useEffect(() => {
    if (selectedId) void refreshDetail(selectedId);
    else setDetail(null);
  }, [selectedId, refreshDetail]);

  const loadAgents = useCallback(async () => {
    try {
      const data = await api<{ agents: EligibleAgent[] }>('/api/super-admin/technology-studio/agents');
      setAgents(data.agents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agents');
    }
  }, []);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (selectedId) await refreshDetail(selectedId);
      await refreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <FlaskConical className="h-6 w-6 text-[#E8501A]" />
            Technology Innovation Studio
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Reference-Based Engineering and Original Innovation share one lifecycle, one existing
            workforce, and one release gate. Configured agents are not reported as operational;
            every execution, build, test and staging claim requires persisted evidence. Production
            deployment is never performed here — the studio stops at an approved release candidate.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refreshProjects()} disabled={loading}>
          <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[340px_1fr]">
        <div className="space-y-4">
          <CreateProjectCard
            busy={busy}
            onCreate={(payload) =>
              act(async () => {
                await api('/api/super-admin/technology-studio/projects', {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                setNotice('Studio project created.');
              })
            }
          />
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Projects</CardTitle>
              <CardDescription>{projects.length} persistent project(s)</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              {!loading && projects.length === 0 && (
                <p className="text-sm text-muted-foreground">No studio projects yet.</p>
              )}
              {projects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => setSelectedId(project.id)}
                  className={`w-full rounded-md border p-3 text-left transition-colors ${
                    selectedId === project.id ? 'border-[#E8501A] bg-orange-50 dark:bg-orange-950/20' : 'hover:bg-muted'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{project.name}</span>
                    {statusBadge(project.status)}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{project.mode === 'reference' ? 'Reference' : 'Original'}</span>
                    <span>·</span>
                    <span>{project.currentPhase}</span>
                    <span>·</span>
                    <span>{project.assignmentCount} agents</span>
                    <span>·</span>
                    <span>
                      {project.completedTaskCount}/{project.taskCount} tasks
                    </span>
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0">
          {!selectedId && (
            <Card>
              <CardContent className="flex h-64 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
                <Workflow className="h-8 w-8" />
                <p>Select or create a project to open its engineering workspace.</p>
              </CardContent>
            </Card>
          )}
          {selectedId && detail && (
            <ProjectWorkspace
              detail={detail}
              agents={agents}
              busy={busy}
              onLoadAgents={loadAgents}
              onAssign={(agentId, role) =>
                act(async () => {
                  await api(`/api/super-admin/technology-studio/projects/${selectedId}/assignments`, {
                    method: 'POST',
                    body: JSON.stringify({ agentId, role }),
                  });
                  setNotice('Existing agent assigned to the project.');
                })
              }
              onCreateTask={(title, phase) =>
                act(async () => {
                  await api(`/api/super-admin/technology-studio/projects/${selectedId}/tasks`, {
                    method: 'POST',
                    body: JSON.stringify({ title, phase }),
                  });
                  setNotice('Task created.');
                })
              }
              onUpdateTask={(taskId, status, progress) =>
                act(async () => {
                  await api(
                    `/api/super-admin/technology-studio/projects/${selectedId}/tasks/${taskId}`,
                    { method: 'PATCH', body: JSON.stringify({ status, progress }) },
                  );
                })
              }
              onCreateWorkspace={(harnessId, branchName) =>
                act(async () => {
                  await api(`/api/super-admin/technology-studio/projects/${selectedId}/workspaces`, {
                    method: 'POST',
                    body: JSON.stringify({ harnessId, branchName }),
                  });
                  setNotice('Temporary workspace registered. No project code executed.');
                })
              }
              onRunStep={(workspaceId, step, fixtureContent) =>
                act(async () => {
                  const data = await api<{ run: { status: string; exitCode: number | null } }>(
                    `/api/super-admin/technology-studio/projects/${selectedId}/runs`,
                    {
                      method: 'POST',
                      body: JSON.stringify({ workspaceId, step, fixtureContent, runType: step === 'node_syntax' ? 'syntax' : 'git' }),
                    },
                  );
                  setNotice(`Verification ${data.run.status} (exit ${data.run.exitCode ?? 'n/a'}).`);
                })
              }
              onCreateCandidate={(payload) =>
                act(async () => {
                  await api(`/api/super-admin/technology-studio/projects/${selectedId}/candidates`, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                  setNotice('Release candidate created. It is not deployable until gates pass.');
                })
              }
              onRecordGate={(candidateId, gateType, status, evidenceArtifactId) =>
                act(async () => {
                  await api(
                    `/api/super-admin/technology-studio/candidates/${candidateId}/gates`,
                    {
                      method: 'POST',
                      body: JSON.stringify({
                        gateType,
                        status,
                        summary: `Operator attested ${gateType}=${status}`,
                        evidence: { artifactId: evidenceArtifactId },
                      }),
                    },
                  );
                })
              }
              onRecordStaging={(candidateId, status, evidenceArtifactId) =>
                act(async () => {
                  await api(`/api/super-admin/technology-studio/candidates/${candidateId}/staging`, {
                    method: 'POST',
                    body: JSON.stringify({
                      status,
                      evidence: { artifactId: evidenceArtifactId },
                    }),
                  });
                })
              }
              onRequestApproval={(candidateId) =>
                act(async () => {
                  await api(`/api/super-admin/technology-studio/projects/${selectedId}/approvals`, {
                    method: 'POST',
                    body: JSON.stringify({ candidateId }),
                  });
                  setNotice('Approval requested. Production deployment remains blocked.');
                })
              }
              onReviewApproval={(approvalId, action) =>
                act(async () => {
                  const data = await api<{ approval: { deploymentExecuted: boolean } }>(
                    `/api/super-admin/technology-studio/approvals/${approvalId}/review`,
                    { method: 'POST', body: JSON.stringify({ action }) },
                  );
                  setNotice(
                    `Approval ${action === 'approve' ? 'approved' : 'rejected'}. Deployment executed: ${
                      data.approval.deploymentExecuted ? 'yes' : 'no'
                    }.`,
                  );
                })
              }
              onReferenceAnalysis={() =>
                act(async () => {
                  await api(`/api/super-admin/technology-studio/projects/${selectedId}/reference-analysis`, {
                    method: 'POST',
                    body: JSON.stringify({ notes: 'Recorded from the studio panel; no reference code executed.' }),
                  });
                  setNotice('Reference notes saved; no automated analysis was performed.');
                })
              }
            />
          )}
        </div>
      </div>
    </div>
  );
}

function CreateProjectCard({
  busy,
  onCreate,
}: {
  busy: boolean;
  onCreate: (payload: Record<string, string>) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'reference' | 'original'>('original');
  const [referenceUrl, setReferenceUrl] = useState('');
  const [objective, setObjective] = useState('');

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">New engineering project</CardTitle>
        <CardDescription>One lifecycle for both innovation modes</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void onCreate({
              name,
              mode,
              objective,
              ...(mode === 'reference' ? { referenceUrl } : {}),
            }).then(() => {
              setName('');
              setReferenceUrl('');
              setObjective('');
            });
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="studio-name">Name</Label>
            <Input id="studio-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="space-y-1">
            <Label>Mode</Label>
            <Select value={mode} onValueChange={(value) => setMode(value as 'reference' | 'original')}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="original">Original Innovation</SelectItem>
                <SelectItem value="reference">Reference-Based Engineering</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {mode === 'reference' && (
            <div className="space-y-1">
              <Label htmlFor="studio-ref">Reference URL (https only)</Label>
              <Input
                id="studio-ref"
                type="url"
                placeholder="https://github.com/org/repo"
                value={referenceUrl}
                onChange={(e) => setReferenceUrl(e.target.value)}
                required
              />
              <p className="text-xs text-muted-foreground">
                The URL is recorded only. This slice does not fetch, clone, or execute reference content.
              </p>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="studio-objective">Objective</Label>
            <Textarea
              id="studio-objective"
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              rows={3}
            />
          </div>
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            Create project
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function ProjectWorkspace({
  detail,
  agents,
  busy,
  onLoadAgents,
  onAssign,
  onCreateTask,
  onUpdateTask,
  onCreateWorkspace,
  onRunStep,
  onCreateCandidate,
  onRecordGate,
  onRecordStaging,
  onRequestApproval,
  onReviewApproval,
  onReferenceAnalysis,
}: {
  detail: ProjectDetail;
  agents: EligibleAgent[];
  busy: boolean;
  onLoadAgents: () => Promise<void>;
  onAssign: (agentId: string, role: string) => Promise<void>;
  onCreateTask: (title: string, phase: string) => Promise<void>;
  onUpdateTask: (taskId: string, status: string, progress: number) => Promise<void>;
  onCreateWorkspace: (harnessId: string, branchName: string) => Promise<void>;
  onRunStep: (workspaceId: string, step: string, fixtureContent?: string) => Promise<void>;
  onCreateCandidate: (payload: Record<string, unknown>) => Promise<void>;
  onRecordGate: (candidateId: string, gateType: string, status: string, evidenceArtifactId: string) => Promise<void>;
  onRecordStaging: (candidateId: string, status: string, evidenceArtifactId: string) => Promise<void>;
  onRequestApproval: (candidateId: string) => Promise<void>;
  onReviewApproval: (approvalId: string, action: 'approve' | 'reject') => Promise<void>;
  onReferenceAnalysis: () => Promise<void>;
}) {
  const { project } = detail;
  const phaseIndex = LIFECYCLE.indexOf(project.currentPhase);
  const progress = phaseIndex < 0 ? 0 : Math.round(((phaseIndex + 1) / LIFECYCLE.length) * 100);
  const [agentId, setAgentId] = useState('');
  const [role, setRole] = useState('engineer');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPhase, setTaskPhase] = useState('planning');
  const [harnessId, setHarnessId] = useState('');
  const [branchName, setBranchName] = useState(`studio/${project.slug}`.slice(0, 80));
  const [workspaceId, setWorkspaceId] = useState('');
  const [step, setStep] = useState('node_syntax');
  const [fixture, setFixture] = useState('export function verify() { return true; }\n');
  const [candidateVersion, setCandidateVersion] = useState('0.1.0');
  const [candidateCommit, setCandidateCommit] = useState(project.latestCommitSha ?? '');
  const [candidateArtifact, setCandidateArtifact] = useState('');
  const [gateEvidenceArtifactId, setGateEvidenceArtifactId] = useState('');
  const [deploymentTarget, setDeploymentTarget] = useState('');
  const [deploymentPlan, setDeploymentPlan] = useState('{"strategy":"manual","steps":["review","authorize"]}');

  const assignedAgentIds = useMemo(() => new Set(detail.assignments.map((a) => a.agentId)), [detail.assignments]);
  const availableAgents = agents.filter((agent) => agent.assignable && !assignedAgentIds.has(agent.id));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                {project.name}
                {statusBadge(project.status)}
              </CardTitle>
              <CardDescription className="mt-1">
                {project.mode === 'reference' ? 'Reference-Based Engineering' : 'Original Innovation'} ·{' '}
                {project.slug}
              </CardDescription>
            </div>
            <div className="text-right text-xs text-muted-foreground">
              <div>Phase: {project.currentPhase}</div>
              <div>Release: {project.releaseStatus}</div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <Progress value={progress} />
          <div className="flex flex-wrap gap-1">
            {LIFECYCLE.map((phase, index) => (
              <Badge key={phase} variant={index <= phaseIndex ? 'default' : 'outline'} className="text-[10px]">
                {phase}
              </Badge>
            ))}
          </div>
          {project.referenceUrl && (
            <p className="break-all text-xs text-muted-foreground">Reference: {project.referenceUrl}</p>
          )}
          {project.objective && <p className="text-sm text-muted-foreground">{project.objective}</p>}
        </CardContent>
      </Card>

      <Tabs defaultValue="workforce">
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="workforce"><Users className="h-3.5 w-3.5" /> Workforce</TabsTrigger>
          <TabsTrigger value="tasks"><Workflow className="h-3.5 w-3.5" /> Tasks</TabsTrigger>
          <TabsTrigger value="workspace"><GitBranch className="h-3.5 w-3.5" /> Workspace</TabsTrigger>
          <TabsTrigger value="evidence"><ShieldCheck className="h-3.5 w-3.5" /> Evidence</TabsTrigger>
          <TabsTrigger value="release"><Rocket className="h-3.5 w-3.5" /> Release</TabsTrigger>
        </TabsList>

        <TabsContent value="workforce" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Reuse existing agents</CardTitle>
              <CardDescription>
                Assignment references existing Agent records. It never creates or re-provisions employees.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => void onLoadAgents()} disabled={busy}>
                  <RefreshCw className="mr-2 h-4 w-4" /> Load eligible agents
                </Button>
                <Select value={agentId} onValueChange={setAgentId}>
                  <SelectTrigger className="w-[260px]"><SelectValue placeholder="Select existing agent" /></SelectTrigger>
                  <SelectContent>
                    {availableAgents.map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        {agent.name} · {agent.departmentName} · {agent.assignmentStatus}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={role} onValueChange={setRole}>
                  <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {['lead', 'engineer', 'reviewer', 'security', 'qa', 'release'].map((r) => (
                      <SelectItem key={r} value={r}>{r}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  disabled={busy || !agentId}
                  onClick={() => void onAssign(agentId, role).then(() => setAgentId(''))}
                >
                  Assign
                </Button>
              </div>
              {agents.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {agents.length} existing agent(s) inspected. {availableAgents.length} assignable.
                  Blocked/suspended identities cannot be assigned.
                </p>
              )}
              <div className="space-y-2">
                {detail.assignments.map((assignment) => (
                  <div key={assignment.id} className="flex items-center justify-between rounded border p-2 text-sm">
                    <div>
                      <span className="font-mono text-xs">{assignment.agentId}</span>
                      <span className="ml-2 text-muted-foreground">{assignment.role}</span>
                    </div>
                    {statusBadge(assignment.status)}
                  </div>
                ))}
                {detail.assignments.length === 0 && (
                  <p className="text-sm text-muted-foreground">No agents assigned yet.</p>
                )}
              </div>
            </CardContent>
          </Card>
          {project.mode === 'reference' && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Reference notes</CardTitle>
                <CardDescription>Stores an operator note only. It does not fetch, analyze, clone, or execute reference code.</CardDescription>
              </CardHeader>
              <CardContent>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void onReferenceAnalysis()}>
                  Save reference-note record
                </Button>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="tasks" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Engineering tasks</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Input
                  className="max-w-sm"
                  placeholder="Task title"
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                />
                <Select value={taskPhase} onValueChange={setTaskPhase}>
                  <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {LIFECYCLE.map((phase) => <SelectItem key={phase} value={phase}>{phase}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  disabled={busy || !taskTitle.trim()}
                  onClick={() => void onCreateTask(taskTitle, taskPhase).then(() => setTaskTitle(''))}
                >
                  Add task
                </Button>
              </div>
              <div className="space-y-2">
                {detail.tasks.map((task) => (
                  <div key={task.id} className="space-y-2 rounded border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium">{task.title}</div>
                        <div className="text-xs text-muted-foreground">{task.phase}</div>
                      </div>
                      {statusBadge(task.status)}
                    </div>
                    <Progress value={task.progress} />
                    {task.blockedReason && <p className="text-xs text-red-600">{task.blockedReason}</p>
                    }
                    <div className="flex flex-wrap gap-2">
                      {task.status !== 'completed' && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void onUpdateTask(task.id, 'completed', 100)}>
                          <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Complete
                        </Button>
                      )}
                      {task.status === 'pending' && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void onUpdateTask(task.id, 'in_progress', 25)}>
                          Start
                        </Button>
                      )}
                      {!['blocked', 'completed', 'cancelled'].includes(task.status) && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void onUpdateTask(task.id, 'blocked', task.progress)}>
                          <XCircle className="mr-1 h-3.5 w-3.5" /> Block
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
                {detail.tasks.length === 0 && <p className="text-sm text-muted-foreground">No tasks yet.</p>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="workspace" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Temporary verification workspace</CardTitle>
              <CardDescription>
                Uses an existing AgentHarness/AgentSession record and a fresh temporary directory. This is not a hardened OS/container sandbox; no untrusted project is cloned or executed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <Input placeholder="Existing harness id" value={harnessId} onChange={(e) => setHarnessId(e.target.value)} />
                <Input placeholder="feature branch" value={branchName} onChange={(e) => setBranchName(e.target.value)} />
              </div>
              <Button size="sm" disabled={busy || !harnessId.trim()} onClick={() => void onCreateWorkspace(harnessId, branchName)}>
                <GitBranch className="mr-2 h-4 w-4" /> Register temporary workspace
              </Button>
              <div className="space-y-2">
                {detail.workspaces.map((workspace) => (
                  <div key={workspace.id} className="rounded border p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs">{workspace.branchName}</span>
                      {statusBadge(workspace.status)}
                    </div>
                    <div className="mt-1 break-all text-xs text-muted-foreground">{workspace.path}</div>
                    <div className="text-xs text-muted-foreground">
                      {workspace.sandboxMode} · network: {workspace.networkPolicy}
                    </div>
                  </div>
                ))}
                {detail.workspaces.length === 0 && <p className="text-sm text-muted-foreground">No workspaces registered.</p>}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Run allowlisted verification</CardTitle>
              <CardDescription>
                Only git status, git diff --check, and node --check are available; no test runner executes code. The temporary directory is destroyed after the check and evidence persists. Process/network isolation is not enforced here.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <Select value={workspaceId} onValueChange={setWorkspaceId}>
                  <SelectTrigger><SelectValue placeholder="Select workspace" /></SelectTrigger>
                  <SelectContent>
                    {detail.workspaces.map((workspace) => (
                      <SelectItem key={workspace.id} value={workspace.id}>
                        {workspace.branchName} · {workspace.status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={step} onValueChange={setStep}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="git_status">git status</SelectItem>
                    <SelectItem value="git_diff_check">git diff --check</SelectItem>
                    <SelectItem value="node_syntax">node --check index.mjs</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Label htmlFor="studio-syntax-fixture">Optional JavaScript syntax fixture (parsed only; never executed)</Label>
              <Textarea
                id="studio-syntax-fixture"
                rows={4}
                value={fixture}
                onChange={(e) => setFixture(e.target.value)}
                className="font-mono text-xs"
              />
              <Button size="sm" disabled={busy || !workspaceId} onClick={() => void onRunStep(workspaceId, step, fixture)}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}
                Run bounded verification check
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="evidence" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Execution and verification evidence</CardTitle>
              <CardDescription>Each row is a persisted run or event. Absent evidence is NOT VERIFIED.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {detail.runs.map((run) => (
                <div key={run.id} className="rounded border p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{run.runType}</span>
                    {statusBadge(run.status)}
                  </div>
                  <div className="text-xs text-muted-foreground">{run.summary ?? run.command ?? 'No summary'}</div>
                  <div className="text-xs text-muted-foreground">
                    exit: {run.exitCode ?? 'n/a'} · artifact: {run.artifactId ?? 'none'}
                  </div>
                </div>
              ))}
              {detail.runs.length === 0 && <p className="text-sm text-muted-foreground">No execution evidence yet.</p>}
              <div className="border-t pt-3">
                <div className="mb-2 text-sm font-medium">Recent events</div>
                <ScrollArea className="h-56">
                  <div className="space-y-2 pr-3">
                    {detail.events.map((event) => (
                      <div key={event.id} className="text-xs">
                        <span className="font-mono text-muted-foreground">{event.type}</span>
                        <span className="ml-2">{event.summary}</span>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="release" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Release candidate</CardTitle>
              <CardDescription>
                The candidate is bound to an exact commit, checksummed artifact, deployment target and plan.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <Input placeholder="version" value={candidateVersion} onChange={(e) => setCandidateVersion(e.target.value)} />
                <Input placeholder="commit SHA" value={candidateCommit} onChange={(e) => setCandidateCommit(e.target.value)} />
                <Input placeholder="artifact id" value={candidateArtifact} onChange={(e) => setCandidateArtifact(e.target.value)} />
                <Input placeholder="deployment target" value={deploymentTarget} onChange={(e) => setDeploymentTarget(e.target.value)} />
              </div>
              <Textarea rows={3} value={deploymentPlan} onChange={(e) => setDeploymentPlan(e.target.value)} className="font-mono text-xs" />
              <Button
                size="sm"
                disabled={busy || !candidateVersion || !candidateCommit || !candidateArtifact || !deploymentTarget}
                onClick={() => {
                  let plan: Record<string, unknown> = {};
                  try {
                    plan = JSON.parse(deploymentPlan);
                  } catch {
                    return;
                  }
                  void onCreateCandidate({
                    version: candidateVersion,
                    commitSha: candidateCommit,
                    artifactId: candidateArtifact,
                    deploymentTarget,
                    deploymentPlan: plan,
                  });
                }}
              >
                Create release candidate
              </Button>
            </CardContent>
          </Card>

          {detail.candidates.map((candidate) => (
            <Card key={candidate.id}>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">{candidate.version}</CardTitle>
                  {statusBadge(candidate.status)}
                </div>
                <CardDescription className="break-all">
                  commit {candidate.commitSha} · target {candidate.deploymentTarget}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="text-xs text-muted-foreground">
                  artifact {candidate.artifactId} · checksum {candidate.artifactChecksum.slice(0, 16)}… · staging{' '}
                  {candidate.stagingStatus}
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`gate-evidence-${candidate.id}`}>Project evidence artifact ID</Label>
                  <Input
                    id={`gate-evidence-${candidate.id}`}
                    value={gateEvidenceArtifactId}
                    onChange={(event) => setGateEvidenceArtifactId(event.target.value)}
                    placeholder="Paste project-linked report artifact ID"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy || !gateEvidenceArtifactId.trim()} onClick={() => void onRecordStaging(candidate.id, 'healthy', gateEvidenceArtifactId)}>
                    Mark staging healthy (with evidence)
                  </Button>
                  {['build', 'tests', 'security', 'quality', 'license'].map((gate) => (
                    <Button key={gate} size="sm" variant="outline" disabled={busy || !gateEvidenceArtifactId.trim()} onClick={() => void onRecordGate(candidate.id, gate, 'passed', gateEvidenceArtifactId)}>
                      {gate}: attest
                    </Button>
                  ))}
                  <Button size="sm" disabled={busy} onClick={() => void onRequestApproval(candidate.id)}>
                    Request Super Admin approval
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  A pass is an operator attestation backed by this project-linked, checksum-verified artifact. The artifact's meaning is not independently interpreted here; production release remains disabled, and this slice does not run arbitrary project tests.
                </p>
              </CardContent>
            </Card>
          ))}

          {detail.approvals.map((approval) => (
            <Card key={approval.id}>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">Approval {approval.id.slice(0, 8)}</CardTitle>
                  <div className="flex gap-2">
                    {statusBadge(approval.status)}
                    {approval.bindingCurrent === false && <Badge variant="destructive">binding invalid</Badge>}
                  </div>
                </div>
                <CardDescription className="break-all">
                  {approval.deploymentTarget} · commit {approval.commitSha}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="break-all font-mono text-xs text-muted-foreground">
                  binding {approval.bindingHash}
                </div>
                <div className="text-xs text-muted-foreground">
                  artifact {approval.artifactId} · checksum {approval.artifactChecksum.slice(0, 16)}…
                </div>
                {approval.status === 'pending' && (
                  <div className="flex gap-2">
                    <Button size="sm" disabled={busy} onClick={() => void onReviewApproval(approval.id, 'approve')}>
                      <CheckCircle2 className="mr-1 h-4 w-4" /> Approve exact binding
                    </Button>
                    <Button size="sm" variant="destructive" disabled={busy} onClick={() => void onReviewApproval(approval.id, 'reject')}>
                      Reject
                    </Button>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  Approval authorizes the release candidate only. It does not execute a production deployment.
                </p>
              </CardContent>
            </Card>
          ))}
        </TabsContent>
      </Tabs>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <MessageSquare className="h-4 w-4" /> Conversation evidence
          </CardTitle>
          <CardDescription>
            Messages are recorded honestly; a reply is not claimed unless the existing agent runtime executed it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {detail.conversations.length === 0 ? (
            <p className="text-sm text-muted-foreground">No conversations yet.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {detail.conversations.map((conversation) => (
                <li key={conversation.id}>
                  {conversation.title} {statusBadge(conversation.status)}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
