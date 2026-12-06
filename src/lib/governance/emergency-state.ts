/**
 * Authoritative emergency-control state.
 *
 * This module is the single answer to "is an emergency control engaged?".
 * Every enforcement point (the policy engine, the HTTP gates, session
 * verification, API-key authentication, the job queue, the AI router and the
 * outbound channels) reads the state from here. Before this module existed the
 * flags were written by two consoles into `Settings`, read by one loader for
 * five call sites, and re-derived from an unrelated table by the autonomy
 * engine — so a stop could be visible in the UI and invisible to the code that
 * was supposed to stop.
 *
 * Storage: `Settings` rows whose key starts with `emergency`.
 *   - canonical keys (`emergency_global_stop`, …) are written by
 *     `./emergency.ts` as `{ enabled, updatedAt, updatedBy, reason }`;
 *   - legacy keys (`emergency:stop_all`, …) were written by the older
 *     `/api/emergency/action` console as `{ active, … }` and are still honoured;
 *   - `emergency_sessions_revoked_at` records the instant of the last
 *     platform-wide session revocation.
 *
 * Failure policy: an unreadable `Settings` table yields `source: 'unavailable'`
 * and every flag false. Callers MUST treat that as "controls cannot be
 * verified" and fail closed for anything that is not a safe read — an
 * unreadable table must never silently become "all controls off".
 */

import { db } from '@/lib/db';
import type { GovernanceState } from './types';

const STATE_CACHE_TTL_MS = 5_000;
const UNAVAILABLE_CACHE_TTL_MS = 1_000;

/** Canonical keys written by `POST /api/emergency` (through `./emergency.ts`). */
export const EMERGENCY_KEYS = {
  globalStop: 'emergency_global_stop',
  readOnly: 'emergency_readonly',
  paidDisabled: 'emergency_disable_paid',
  externalCommsStopped: 'emergency_stop_communication',
  queuesStopped: 'emergency_stop_queues',
  apiKeysBlocked: 'emergency_block_apikeys',
  gpuJobsStopped: 'emergency_stop_gpu',
} as const;

/** Every emergency row shares this prefix, so one indexed range read is enough. */
export const EMERGENCY_KEY_PREFIX = 'emergency';

/** Instant of the last platform-wide session revocation (see `./emergency.ts`). */
export const SESSION_REVOCATION_KEY = 'emergency_sessions_revoked_at';

/**
 * A readable state with nothing engaged. Exported for tests and for callers
 * that need a neutral default — never as a substitute for a real read.
 */
export const NO_EMERGENCY_STATE: GovernanceState = Object.freeze({
  globalStop: false,
  readOnly: false,
  paidDisabled: false,
  externalCommsStopped: false,
  queuesStopped: false,
  apiKeysBlocked: false,
  gpuJobsStopped: false,
  sessionsRevokedAt: null,
  source: 'database',
  capturedAt: 0,
});

// The cache lives on `globalThis`, not in a module variable, for the same reason
// the Prisma client module keeps its client there: instrumentation, route
// handlers and server components can be distinct module graphs in one process.
// With a module variable, a control engaged in one graph would reset only that
// graph's cache and every other graph would keep enforcing the previous answer
// for up to the cache TTL. One process, one answer.
//
// Consequence for tests: `vi.resetModules()` no longer clears the cache, so the
// shared test setup (`__tests__/setup.ts`) nulls this key before every test.
const CACHE_KEY = '__aloEmergencyStateCache';
type StateCache = { state: GovernanceState; expiresAt: number };
const cacheHolder = globalThis as unknown as { [CACHE_KEY]?: StateCache | null };

function readCache(): StateCache | null {
  return cacheHolder[CACHE_KEY] ?? null;
}

function writeCache(value: StateCache | null): void {
  cacheHolder[CACHE_KEY] = value;
}

/** Drop the cached state. Called by every writer so a stop takes effect at once. */
export function resetGovernanceStateCache(): void {
  writeCache(null);
}

/**
 * Last state read by this process, if it has not expired. Synchronous, for
 * code paths that cannot await (the AI router's `route()`). `null` means "no
 * fresh read" — callers must then keep their fail-closed posture.
 */
export function peekGovernanceState(now: number = Date.now()): GovernanceState | null {
  const cache = readCache();
  return cache && cache.expiresAt > now ? cache.state : null;
}

export function readEnabled(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false' || trimmed === '') return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      const record = parsed as { enabled?: unknown; active?: unknown };
      // Two historical writers exist: the canonical console stores `{enabled}`
      // and the legacy `/api/emergency/action` console stores `{active}`. Both
      // must be honoured or a stop set through one console would be invisible
      // to the other.
      return record.enabled === true || record.active === true;
    }
    return parsed === true;
  } catch {
    return false;
  }
}

function readTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { revokedAt?: unknown };
      if (typeof parsed.revokedAt !== 'string') return null;
      candidate = parsed.revokedAt;
    } catch {
      return null;
    }
  }
  const time = Date.parse(candidate);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

const GPU_JOB_TYPE_TOKEN = /(^|[.:_-])(gpu|cuda|nvidia)([.:_-]|$)/i;
const GPU_JOB_TYPE_PREFIX = /^(render|train|training|finetune|fine[_-]?tune|inference|media|video|image)[.:_-]/i;

/**
 * True when a queue job type is GPU-class work.
 *
 * There is no dedicated GPU queue today, so the classification is explicit and
 * conservative: a job whose type names a GPU runtime, or whose type is a
 * render / training / media job, is treated as GPU work for the purposes of the
 * `emergency_stop_gpu` control. Agent, workflow, CRM and voice job types do not
 * match.
 */
export function isGpuJobType(jobType: string): boolean {
  if (typeof jobType !== 'string' || jobType.length === 0) return false;
  return GPU_JOB_TYPE_TOKEN.test(jobType) || GPU_JOB_TYPE_PREFIX.test(jobType);
}

export function unavailableGovernanceState(now: number, detail: string): GovernanceState {
  return {
    globalStop: false,
    readOnly: false,
    paidDisabled: false,
    externalCommsStopped: false,
    queuesStopped: false,
    apiKeysBlocked: false,
    gpuJobsStopped: false,
    sessionsRevokedAt: null,
    source: 'unavailable',
    capturedAt: now,
    detail,
  };
}

export async function loadGovernanceState(options: { refresh?: boolean; now?: number } = {}): Promise<GovernanceState> {
  const now = options.now ?? Date.now();
  const cached = readCache();
  if (!options.refresh && cached && cached.expiresAt > now) return cached.state;

  try {
    // Only the emergency rows are needed. The previous unfiltered read pulled
    // every `session:*` row (one JSON blob per legacy session) on each refresh.
    const rows = await db.settings.findMany({
      where: { key: { startsWith: EMERGENCY_KEY_PREFIX } },
      select: { key: true, value: true },
    });
    const byKey = new Map(
      rows.map((row: { key: string; value: string }) => [row.key, row.value] as const),
    );
    const flag = (...keys: string[]) => keys.some((key) => readEnabled(byKey.get(key)));
    const state: GovernanceState = {
      globalStop: flag(EMERGENCY_KEYS.globalStop, 'emergency:global_stop', 'emergency:stop_all'),
      readOnly: flag(EMERGENCY_KEYS.readOnly, 'emergency:read_only_mode'),
      paidDisabled: flag(EMERGENCY_KEYS.paidDisabled, 'emergency:disable_paid_services'),
      externalCommsStopped: flag(EMERGENCY_KEYS.externalCommsStopped, 'emergency:stop_all_communication'),
      queuesStopped: flag(EMERGENCY_KEYS.queuesStopped, 'emergency:stop_queues'),
      apiKeysBlocked: flag(EMERGENCY_KEYS.apiKeysBlocked, 'emergency:block_api_keys'),
      gpuJobsStopped: flag(EMERGENCY_KEYS.gpuJobsStopped, 'emergency:stop_gpu_jobs'),
      sessionsRevokedAt: readTimestamp(byKey.get(SESSION_REVOCATION_KEY)),
      source: 'database',
      capturedAt: now,
    };
    writeCache({ state, expiresAt: now + STATE_CACHE_TTL_MS });
    return state;
  } catch (error) {
    const state = unavailableGovernanceState(
      now,
      error instanceof Error ? error.message.slice(0, 200) : 'unknown error',
    );
    // Do not cache an unavailable read for long — the next call should retry.
    writeCache({ state, expiresAt: now + UNAVAILABLE_CACHE_TTL_MS });
    return state;
  }
}
