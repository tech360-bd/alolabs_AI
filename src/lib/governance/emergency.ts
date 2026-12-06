/**
 * Emergency-control mutation service.
 *
 * The consoles (`POST /api/emergency`, `POST /api/emergency/action`) used to
 * write a `Settings` row and nothing else: no owner check beyond the route's
 * role list, no side effects, no audit trail. "Revoke all sessions" revoked
 * nothing, "stop queues" stopped nothing, "stop GPU jobs" stopped nothing, and
 * any `admin` could silently lift a stop that a `super_admin` had set.
 *
 * This module is the only writer. It guarantees, for every change:
 *   1. owner-only authority — the platform owner role (`super_admin`) and
 *      nothing else, enforced here rather than in each route;
 *   2. a recorded reason when a control is LIFTED (recovery is the dangerous
 *      direction and must be attributable);
 *   3. real side effects — sessions are revoked, queued and running jobs are
 *      cancelled, the session-revocation floor is written;
 *   4. an append-only audit event that is written BEFORE anything changes, so a
 *      change that cannot be audited does not happen;
 *   5. an immediate cache reset in this process; other processes pick the state
 *      up within the loader's short TTL.
 *
 * Enforcement itself lives at the points of use (policy engine, HTTP gates,
 * session verification, API-key authentication, job queue, AI router, outbound
 * channels) and reads the state through `./emergency-state`.
 */

import { db } from '@/lib/db';
import { writeAuditEvent } from '@/lib/audit-events';
import { SESSION_KEY_PREFIX } from '@/lib/session-token';
import {
  SESSION_REVOCATION_KEY,
  isGpuJobType,
  resetGovernanceStateCache,
} from './emergency-state';

/** The only platform role that may engage or lift an emergency control. */
export const EMERGENCY_OWNER_ROLE = 'super_admin';

/** Minimum length of the reason required to lift a control. */
export const MIN_LIFT_REASON_LENGTH = 8;

const USER_SESSIONS_INDEX_PREFIX = 'user:sessions:';

export type EmergencyControlId =
  | 'global_stop'
  | 'read_only'
  | 'disable_paid'
  | 'stop_communication'
  | 'stop_queues'
  | 'block_apikeys'
  | 'stop_gpu'
  | 'revoke_sessions';

export interface EmergencyControlDefinition {
  id: EmergencyControlId;
  /** Canonical `Settings` key — the one `GET /api/emergency` reports. */
  key: string;
  /** Key written by the legacy `/api/emergency/action` console. */
  legacyKey: string;
  /** Every name the consoles may use for this control. */
  aliases: readonly string[];
  label: string;
  /** What the control actually enforces today, in one sentence. */
  enforces: string;
}

/**
 * Listed in activation order: a global stop goes on first and comes off last,
 * so there is never a window where the platform is half-stopped while the
 * owner believes it is fully stopped.
 */
export const EMERGENCY_CONTROLS: readonly EmergencyControlDefinition[] = [
  {
    id: 'global_stop',
    key: 'emergency_global_stop',
    legacyKey: 'emergency:global_stop',
    aliases: ['global_stop', 'globalstop', 'stop_all', 'all'],
    label: 'Global Emergency Stop',
    enforces:
      'Denies every non-read action in the policy engine, refuses state-changing HTTP requests, stops job dispatch, suspends AI inference and cancels queued and running jobs.',
  },
  {
    id: 'stop_communication',
    key: 'emergency_stop_communication',
    legacyKey: 'emergency:stop_all_communication',
    aliases: ['stop_communication', 'stop_all_communication', 'externalcommsstopped'],
    label: 'Stop All External Communication',
    enforces:
      'Refuses outbound email, social publishing, WhatsApp, SMS and voice dialling, and denies external.communicate / content.publish in the policy engine.',
  },
  {
    id: 'block_apikeys',
    key: 'emergency_block_apikeys',
    legacyKey: 'emergency:block_api_keys',
    aliases: ['block_apikeys', 'block_api_keys', 'apikeysblocked'],
    label: 'Block All Company API Keys',
    enforces:
      'Refuses every company and platform API key at authentication time. Keys are not deleted and become usable again when the control is lifted.',
  },
  {
    id: 'disable_paid',
    key: 'emergency_disable_paid',
    legacyKey: 'emergency:disable_paid_services',
    aliases: ['disable_paid', 'disable_paid_services', 'paiddisabled'],
    label: 'Disable Paid Services',
    enforces:
      'Blocks paid AI providers in the router (local and verified-free only) and denies paid provider calls in the policy engine.',
  },
  {
    id: 'stop_queues',
    key: 'emergency_stop_queues',
    legacyKey: 'emergency:stop_queues',
    aliases: ['stop_queues', 'queuesstopped'],
    label: 'Stop All Job Queues',
    enforces:
      'Refuses new jobs, claims nothing for workers, and cancels queued and running jobs. Cancelled jobs are not retried.',
  },
  {
    id: 'stop_gpu',
    key: 'emergency_stop_gpu',
    legacyKey: 'emergency:stop_gpu_jobs',
    aliases: ['stop_gpu', 'stop_gpu_jobs', 'gpujobsstopped'],
    label: 'Stop All GPU Jobs',
    enforces:
      'Cancels queued and running GPU-class jobs and refuses new ones. GPU-class job types are those naming a GPU runtime or a render / training / media workload.',
  },
  {
    id: 'read_only',
    key: 'emergency_readonly',
    legacyKey: 'emergency:read_only_mode',
    aliases: ['read_only', 'readonly', 'read_only_mode'],
    label: 'Activate Read-Only Mode',
    enforces:
      'Denies state-changing actions in the policy engine and refuses state-changing HTTP requests. Reads continue.',
  },
  {
    id: 'revoke_sessions',
    key: 'emergency_revoke_sessions',
    legacyKey: 'emergency:revoke_sessions',
    aliases: ['revoke_sessions'],
    label: 'Revoke All Active Sessions',
    enforces:
      'Revokes every database session and removes every legacy session row, then records a revocation floor that invalidates any session issued at or before that instant.',
  },
];

const CONTROLS_BY_ALIAS = new Map<string, EmergencyControlDefinition>();
for (const definition of EMERGENCY_CONTROLS) {
  for (const alias of [definition.id, definition.key, definition.legacyKey, ...definition.aliases]) {
    CONTROLS_BY_ALIAS.set(alias.toLowerCase(), definition);
  }
}

/** Resolve a control by id, canonical key, legacy key or console action name. */
export function resolveEmergencyControl(name: string): EmergencyControlDefinition | null {
  if (typeof name !== 'string') return null;
  return CONTROLS_BY_ALIAS.get(name.trim().toLowerCase()) ?? null;
}

export class EmergencyControlError extends Error {
  constructor(
    public readonly status: 400 | 403 | 409 | 500,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EmergencyControlError';
  }
}

export interface EmergencyActor {
  userId: string;
  role: string;
  name?: string | null;
  ipAddress?: string | null;
  requestId?: string | null;
}

export interface EmergencyChangeResult {
  control: EmergencyControlId;
  key: string;
  enabled: boolean;
  changedAt: string;
  /** Counts and facts about what the change actually did. */
  effects: Record<string, number | string | boolean>;
}

function assertOwner(actor: EmergencyActor): void {
  if (!actor || typeof actor.userId !== 'string' || actor.userId.length === 0) {
    throw new EmergencyControlError(403, 'EMERGENCY_OWNER_ONLY', 'An identified platform owner is required to change emergency controls.');
  }
  if (actor.role !== EMERGENCY_OWNER_ROLE) {
    throw new EmergencyControlError(
      403,
      'EMERGENCY_OWNER_ONLY',
      `Only the platform owner (${EMERGENCY_OWNER_ROLE}) may engage or lift emergency controls.`,
    );
  }
}

function normaliseReason(reason: unknown): string {
  return typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
}

async function persistFlags(
  definition: EmergencyControlDefinition,
  enabled: boolean,
  actor: EmergencyActor,
  reason: string,
  at: Date,
): Promise<void> {
  const canonical = JSON.stringify({
    enabled,
    updatedAt: at.toISOString(),
    updatedBy: actor.userId,
    reason: reason || null,
  });
  const legacy = JSON.stringify({
    active: enabled,
    activatedAt: enabled ? at.toISOString() : null,
    activatedBy: enabled ? actor.name ?? actor.userId : null,
  });
  // Both key namespaces are written so neither console can show a state the
  // loader disagrees with. The loader ORs the two, so lifting must clear both.
  await db.settings.upsert({
    where: { key: definition.key },
    update: { value: canonical, type: 'json', updatedAt: at },
    create: { key: definition.key, value: canonical, type: 'json' },
  });
  await db.settings.upsert({
    where: { key: definition.legacyKey },
    update: { value: legacy, type: 'json', updatedAt: at },
    create: { key: definition.legacyKey, value: legacy, type: 'json' },
  });
  // The emergency panel lists activity from `ServerLog`; keep that feed working.
  await db.serverLog.create({
    data: {
      level: enabled ? 'error' : 'info',
      message: `emergency: ${definition.key} ${enabled ? 'ACTIVATED' : 'DEACTIVATED'}`,
      metadata: JSON.stringify({
        control: definition.id,
        enabled,
        by: actor.userId,
        reason: reason || null,
      }),
    },
  });
}

async function revokeAllSessions(actor: EmergencyActor, at: Date): Promise<Record<string, number>> {
  // Floor first: every process starts rejecting sessions issued at or before
  // this instant immediately, before the row updates land.
  const floor = at.toISOString();
  await db.settings.upsert({
    where: { key: SESSION_REVOCATION_KEY },
    update: {
      value: JSON.stringify({ revokedAt: floor, revokedBy: actor.userId }),
      type: 'json',
      updatedAt: at,
    },
    create: {
      key: SESSION_REVOCATION_KEY,
      value: JSON.stringify({ revokedAt: floor, revokedBy: actor.userId }),
      type: 'json',
    },
  });
  const sessions = await db.session.updateMany({
    where: { revokedAt: null },
    data: { revokedAt: at },
  });
  const legacy = await db.settings.deleteMany({ where: { key: { startsWith: SESSION_KEY_PREFIX } } });
  const indexes = await db.settings.deleteMany({ where: { key: { startsWith: USER_SESSIONS_INDEX_PREFIX } } });
  return {
    sessionsRevoked: sessions.count,
    legacySessionRowsRemoved: legacy.count,
    sessionIndexRowsRemoved: indexes.count,
  };
}

async function cancelQueueWork(
  control: EmergencyControlId,
  gpuOnly: boolean,
  at: Date,
): Promise<Record<string, number>> {
  const reason = `Cancelled by emergency control ${control}`;
  const activeStatuses = ['queued', 'processing'];
  const active = { status: { in: activeStatuses } };
  const data = {
    status: 'cancelled',
    error: reason,
    completedAt: at,
    lockedBy: null,
    lockExpiresAt: null,
  };

  if (!gpuOnly) {
    const cancelled = await db.queueItem.updateMany({ where: active, data });
    return { queueItemsCancelled: cancelled.count };
  }

  const candidates = await db.queueItem.findMany({ where: active, select: { id: true, jobType: true } });
  const ids = candidates.filter((item) => isGpuJobType(item.jobType)).map((item) => item.id);
  if (ids.length === 0) return { queueItemsCancelled: 0 };
  const cancelled = await db.queueItem.updateMany({
    where: { id: { in: ids }, status: { in: activeStatuses } },
    data,
  });
  return { queueItemsCancelled: cancelled.count };
}

async function countKeysBlocked(): Promise<Record<string, number>> {
  const [companyKeys, platformKeys] = await Promise.all([
    db.companyApiKey.count({ where: { isActive: true } }),
    db.aiApiKey.count({ where: { isActive: true, revokedAt: null } }),
  ]);
  return { companyKeysBlocked: companyKeys, platformKeysBlocked: platformKeys };
}

async function applyActivationEffects(
  definition: EmergencyControlDefinition,
  actor: EmergencyActor,
  at: Date,
): Promise<Record<string, number | string | boolean>> {
  switch (definition.id) {
    case 'revoke_sessions':
      return revokeAllSessions(actor, at);
    case 'global_stop':
    case 'stop_queues':
      return cancelQueueWork(definition.id, false, at);
    case 'stop_gpu':
      return cancelQueueWork(definition.id, true, at);
    case 'block_apikeys':
      return countKeysBlocked();
    default:
      return {};
  }
}

export interface SetEmergencyControlInput {
  /** Control id, canonical key, legacy key or console action name. */
  control: string;
  enabled: boolean;
  /** Required when lifting a control. */
  reason?: string | null;
  actor: EmergencyActor;
}

/**
 * Engage or lift one emergency control.
 *
 * Throws `EmergencyControlError` (400/403) for an unknown control, a non-owner
 * actor, or a lift without a reason. Nothing is written in those cases.
 */
export async function setEmergencyControl(input: SetEmergencyControlInput): Promise<EmergencyChangeResult> {
  const definition = resolveEmergencyControl(input.control);
  if (!definition) {
    throw new EmergencyControlError(400, 'UNKNOWN_CONTROL', `Unknown emergency control "${String(input.control)}".`);
  }
  assertOwner(input.actor);

  const enabled = input.enabled === true;
  const reason = normaliseReason(input.reason);
  if (!enabled && reason.length < MIN_LIFT_REASON_LENGTH) {
    throw new EmergencyControlError(
      400,
      'REASON_REQUIRED',
      `Lifting "${definition.label}" requires a reason of at least ${MIN_LIFT_REASON_LENGTH} characters.`,
    );
  }

  const at = new Date();

  // Intent first, and mandatory: a control change that cannot be audited must
  // not happen. This is the one place in the platform where an audit failure is
  // not swallowed.
  await writeAuditEvent({
    actorUserId: input.actor.userId,
    action: enabled ? 'emergency.activate' : 'emergency.lift',
    resource: 'emergency-control',
    resourceId: definition.id,
    requestId: input.actor.requestId ?? null,
    ipAddress: input.actor.ipAddress ?? null,
    details: {
      control: definition.id,
      settingsKey: definition.key,
      enabled,
      reason: reason || null,
      actorRole: input.actor.role,
    },
  });

  await persistFlags(definition, enabled, input.actor, reason, at);
  const effects = enabled ? await applyActivationEffects(definition, input.actor, at) : {};

  // This process sees the change at once; others within the loader's TTL.
  resetGovernanceStateCache();

  // Outcome record (counts). Best effort: the control is already engaged and
  // the intent event is already durable.
  await writeAuditEvent({
    actorUserId: input.actor.userId,
    action: 'emergency.effects',
    resource: 'emergency-control',
    resourceId: definition.id,
    requestId: input.actor.requestId ?? null,
    ipAddress: input.actor.ipAddress ?? null,
    details: { control: definition.id, enabled, ...effects },
  }).catch(() => undefined);

  return {
    control: definition.id,
    key: definition.key,
    enabled,
    changedAt: at.toISOString(),
    effects,
  };
}

/**
 * Engage or lift every control ("stop all" / "clear all").
 *
 * Activation follows `EMERGENCY_CONTROLS` order (global stop first); lifting
 * runs in reverse (global stop last).
 */
export async function setAllEmergencyControls(input: {
  enabled: boolean;
  reason?: string | null;
  actor: EmergencyActor;
}): Promise<EmergencyChangeResult[]> {
  // Validate once so a bad actor or a missing reason cannot leave the platform
  // half-stopped by failing on the second control.
  assertOwner(input.actor);
  const enabled = input.enabled === true;
  const reason = normaliseReason(input.reason);
  if (!enabled && reason.length < MIN_LIFT_REASON_LENGTH) {
    throw new EmergencyControlError(
      400,
      'REASON_REQUIRED',
      `Lifting emergency controls requires a reason of at least ${MIN_LIFT_REASON_LENGTH} characters.`,
    );
  }

  const ordered = enabled ? EMERGENCY_CONTROLS : [...EMERGENCY_CONTROLS].reverse();
  const results: EmergencyChangeResult[] = [];
  for (const definition of ordered) {
    results.push(
      await setEmergencyControl({ control: definition.id, enabled, reason, actor: input.actor }),
    );
  }
  return results;
}
