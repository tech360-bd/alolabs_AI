/**
 * Super Admin "Add Anything" Service Registry.
 *
 * ONE Runtime rule: the super admin dashboard can register ANY external or
 * self-hosted system (integration, self-hosted stack, connector, custom
 * service) — but every registration goes through this single, fail-closed
 * validation + persistence layer. There is no second write path, and there is
 * no raw-credential storage here (credentials stay in the secret manager and
 * are referenced by `credentialRef`).
 *
 * License compliance is executable, not documented (same contract as
 * `src/lib/integrations/registry.ts`):
 * - `AVOID` is rejected outright.
 * - `REUSE` is only allowed for `permissive` / `weak-copyleft` licenses.
 * - strong copyleft (network or process), source-available and custom model
 *   licenses must be registered as `API_INTEGRATE` (connect to a separately
 *   hosted instance) or `LEARN` (clean-room reference only).
 */

import { db } from '@/lib/db';
import { writeAuditEvent } from '@/lib/audit-events';

export type ServiceEntryStatus = 'pending' | 'active' | 'disabled';

/** Same taxonomy as the adapter contract, so entries map 1:1 onto adapters. */
export const SERVICE_ENTRY_CATEGORIES = [
  'crm',
  'messaging',
  'content',
  'media',
  'telephony',
  'automation',
  'gateway',
  'ai-chat',
  'coding-agent',
  'deploy',
  'cms',
  'nocode',
  'workflow',
  'storage',
  'analytics',
  'other',
] as const;
export type ServiceEntryCategory = (typeof SERVICE_ENTRY_CATEGORIES)[number];

export const SERVICE_ENTRY_KINDS = [
  'self-hosted-stack',
  'integration',
  'connector',
  'internal-service',
  'custom',
] as const;
export type ServiceEntryKind = (typeof SERVICE_ENTRY_KINDS)[number];

export const SERVICE_LICENSE_CLASSES = [
  'permissive',
  'weak-copyleft',
  'strong-copyleft-network',
  'strong-copyleft-process',
  'source-available',
  'custom-model-license',
  'proprietary',
] as const;
export type ServiceLicenseClass = (typeof SERVICE_LICENSE_CLASSES)[number];

export const SERVICE_STRATEGIES = ['REUSE', 'API_INTEGRATE', 'LEARN', 'AVOID'] as const;
export type ServiceStrategy = (typeof SERVICE_STRATEGIES)[number];

const LICENSE_CLASSES_THAT_FORBID_REUSE: ReadonlySet<ServiceLicenseClass> = new Set([
  'strong-copyleft-network',
  'strong-copyleft-process',
  'source-available',
  'custom-model-license',
  'proprietary',
]);

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{1,78}[a-z0-9]$/;
const MAX_DISPLAY_NAME = 120;
const MAX_NOTES = 4_000;
const MAX_METADATA_JSON = 16_000;
const MAX_CREDENTIAL_REF = 200;
const MAX_BASE_URL = 500;
const MAX_LICENSE_SPDX = 80;

export interface ServiceEntryInput {
  slug: string;
  displayName: string;
  category: ServiceEntryCategory;
  kind: ServiceEntryKind;
  baseUrl?: string;
  licenseSpdx?: string;
  licenseClass: ServiceLicenseClass;
  strategy: ServiceStrategy;
  status?: ServiceEntryStatus;
  credentialRef?: string;
  notes?: string;
  metadataJson?: string;
  upstreamRepo?: string;
}

export interface ValidatedServiceEntry {
  slug: string;
  displayName: string;
  category: ServiceEntryCategory;
  kind: ServiceEntryKind;
  baseUrl: string | null;
  licenseSpdx: string | null;
  licenseClass: ServiceLicenseClass;
  strategy: ServiceStrategy;
  status: ServiceEntryStatus;
  credentialRef: string | null;
  notes: string | null;
  metadataJson: string | null;
  upstreamRepo: string | null;
}

export type ServiceValidationResult =
  | { ok: true; value: ValidatedServiceEntry }
  | { ok: false; errors: string[] };

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

/** Structural URL check only. No fetch, no DNS: registration must work for
 * internal hostnames (docker network aliases) that this process cannot
 * resolve. Actual runtime calls go through the adapter layer, which applies
 * the SSRF guard (src/lib/security/ssrf.ts). */
export function validateServiceBaseUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, url: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'baseUrl must be a string' };
  const url = raw.trim();
  if (url.length > MAX_BASE_URL) return { ok: false, error: `baseUrl exceeds ${MAX_BASE_URL} characters` };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: 'baseUrl must be an absolute http(s) URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'baseUrl must use http or https' };
  }
  if (!parsed.hostname) return { ok: false, error: 'baseUrl must include a hostname' };
  return { ok: true, url };
}

/** Pure, fail-closed validation. No DB, no network — unit-testable. */
export function validateServiceEntry(raw: unknown): ServiceValidationResult {
  const errors: string[] = [];
  const input = (raw ?? {}) as Partial<ServiceEntryInput>;

  const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
  if (!SLUG_PATTERN.test(slug)) {
    errors.push(
      'slug must be 3-80 chars of lowercase letters, digits, dots, dashes or underscores, starting/ending alphanumeric',
    );
  }

  const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  if (!displayName || displayName.length > MAX_DISPLAY_NAME) {
    errors.push(`displayName is required and must be at most ${MAX_DISPLAY_NAME} characters`);
  }

  if (!SERVICE_ENTRY_CATEGORIES.includes(input.category as ServiceEntryCategory)) {
    errors.push(`category must be one of: ${SERVICE_ENTRY_CATEGORIES.join(', ')}`);
  }
  if (!SERVICE_ENTRY_KINDS.includes(input.kind as ServiceEntryKind)) {
    errors.push(`kind must be one of: ${SERVICE_ENTRY_KINDS.join(', ')}`);
  }

  const licenseClass = input.licenseClass;
  if (!SERVICE_LICENSE_CLASSES.includes(licenseClass as ServiceLicenseClass)) {
    errors.push(`licenseClass must be one of: ${SERVICE_LICENSE_CLASSES.join(', ')}`);
  }

  const strategy = input.strategy;
  if (!SERVICE_STRATEGIES.includes(strategy as ServiceStrategy)) {
    errors.push(`strategy must be one of: ${SERVICE_STRATEGIES.join(', ')}`);
  }

  const baseUrlCheck = validateServiceBaseUrl(input.baseUrl);
  if (!baseUrlCheck.ok) errors.push(baseUrlCheck.error);

  let licenseSpdx: string | null = null;
  if (isNonEmptyString(input.licenseSpdx)) {
    const trimmed = input.licenseSpdx.trim();
    if (trimmed.length > MAX_LICENSE_SPDX) {
      errors.push(`licenseSpdx must be at most ${MAX_LICENSE_SPDX} characters`);
    } else {
      licenseSpdx = trimmed;
    }
  }

  let credentialRef: string | null = null;
  if (isNonEmptyString(input.credentialRef)) {
    const trimmed = input.credentialRef.trim();
    if (trimmed.length > MAX_CREDENTIAL_REF) {
      errors.push(`credentialRef must be at most ${MAX_CREDENTIAL_REF} characters (store the secret itself in the secret manager)`);
    } else if (/\b(bearer\s|sk-|api[_-]?key\s*=|password\s*=)/i.test(trimmed)) {
      errors.push('credentialRef must be a reference/name, never a raw secret');
    } else {
      credentialRef = trimmed;
    }
  }

  let notes: string | null = null;
  if (isNonEmptyString(input.notes)) {
    const trimmed = input.notes.trim();
    if (trimmed.length > MAX_NOTES) errors.push(`notes must be at most ${MAX_NOTES} characters`);
    else notes = trimmed;
  }

  let metadataJson: string | null = null;
  if (isNonEmptyString(input.metadataJson)) {
    const trimmed = input.metadataJson.trim();
    if (trimmed.length > MAX_METADATA_JSON) {
      errors.push(`metadataJson must be at most ${MAX_METADATA_JSON} characters`);
    } else {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          errors.push('metadataJson must be a JSON object');
        } else {
          metadataJson = trimmed;
        }
      } catch {
        errors.push('metadataJson must be valid JSON');
      }
    }
  }

  let upstreamRepo: string | null = null;
  if (isNonEmptyString(input.upstreamRepo)) {
    const trimmed = input.upstreamRepo.trim();
    if (trimmed.length > 300) errors.push('upstreamRepo must be at most 300 characters');
    else upstreamRepo = trimmed;
  }

  // Executable license policy (fail-closed, mirrors integrations/registry.ts).
  if (SERVICE_STRATEGIES.includes(strategy as ServiceStrategy) && strategy === 'AVOID') {
    errors.push('strategy AVOID is rejected: this entry must not be integrated (license/ToS risk)');
  }
  if (
    SERVICE_LICENSE_CLASSES.includes(licenseClass as ServiceLicenseClass) &&
    SERVICE_STRATEGIES.includes(strategy as ServiceStrategy) &&
    strategy === 'REUSE' &&
    LICENSE_CLASSES_THAT_FORBID_REUSE.has(licenseClass as ServiceLicenseClass)
  ) {
    errors.push(
      `strategy REUSE is not allowed for licenseClass "${licenseClass}": use API_INTEGRATE (separately hosted instance) or LEARN (clean-room reference)`,
    );
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      slug,
      displayName,
      category: input.category as ServiceEntryCategory,
      kind: input.kind as ServiceEntryKind,
      baseUrl: baseUrlCheck.ok && baseUrlCheck.url !== '' ? baseUrlCheck.url : null,
      licenseSpdx,
      licenseClass: licenseClass as ServiceLicenseClass,
      strategy: strategy as ServiceStrategy,
      status: input.status && ['pending', 'active', 'disabled'].includes(input.status) ? input.status : 'pending',
      credentialRef,
      notes,
      metadataJson,
      upstreamRepo,
    },
  };
}

export const SUPER_ADMIN_ROLES: readonly string[] = ['super_admin', 'platform_super_admin'];

export function isSuperAdminRole(role: string): boolean {
  return SUPER_ADMIN_ROLES.includes(role);
}

export interface ServiceEntryRecord {
  id: string;
  slug: string;
  displayName: string;
  category: string;
  kind: string;
  baseUrl: string | null;
  licenseSpdx: string | null;
  licenseClass: string;
  strategy: string;
  status: string;
  credentialRef: string | null;
  notes: string | null;
  metadataJson: string | null;
  upstreamRepo: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Idempotent upsert by slug: re-adding an existing slug updates it in place. */
export async function addServiceEntry(
  input: ServiceEntryInput,
  actor: { userId: string; role: string },
): Promise<{ ok: true; entry: ServiceEntryRecord; created: boolean } | { ok: false; errors: string[] }> {
  if (!isSuperAdminRole(actor.role)) return { ok: false, errors: ['only super_admin / platform_super_admin may add service entries'] };
  const check = validateServiceEntry(input);
  if (!check.ok) return { ok: false, errors: check.errors };

  const existing = await db.superAdminServiceEntry.findUnique({ where: { slug: check.value.slug } });
  const data = { ...check.value };
  const saved = existing
    ? await db.superAdminServiceEntry.update({ where: { slug: data.slug }, data })
    : await db.superAdminServiceEntry.create({ data: { ...data, createdBy: actor.userId } });

  await writeAuditEvent({
    actorUserId: actor.userId,
    action: existing ? 'super_admin.service_entry.update' : 'super_admin.service_entry.create',
    resource: `super-admin-service:${saved.slug}`,
  });
  return { ok: true, entry: saved as ServiceEntryRecord, created: !existing };
}

export async function listServiceEntries(filter?: {
  category?: string;
  status?: string;
}): Promise<ServiceEntryRecord[]> {
  const where: Record<string, string> = {};
  if (filter?.category) where.category = filter.category;
  if (filter?.status) where.status = filter.status;
  const rows = await db.superAdminServiceEntry.findMany({ where, orderBy: { createdAt: 'desc' } });
  return rows as ServiceEntryRecord[];
}

export async function getServiceEntry(idOrSlug: string): Promise<ServiceEntryRecord | null> {
  const byId = await db.superAdminServiceEntry.findUnique({ where: { id: idOrSlug } });
  if (byId) return byId as ServiceEntryRecord;
  const bySlug = await db.superAdminServiceEntry.findUnique({ where: { slug: idOrSlug } });
  return (bySlug as ServiceEntryRecord) ?? null;
}

export async function updateServiceEntry(
  idOrSlug: string,
  patch: Partial<ServiceEntryInput>,
  actor: { userId: string; role: string },
): Promise<{ ok: true; entry: ServiceEntryRecord } | { ok: false; errors: string[] }> {
  if (!isSuperAdminRole(actor.role)) return { ok: false, errors: ['only super_admin / platform_super_admin may update service entries'] };
  const current = await getServiceEntry(idOrSlug);
  if (!current) return { ok: false, errors: ['service entry not found'] };

  const merged: ServiceEntryInput = {
    slug: patch.slug ?? current.slug,
    displayName: patch.displayName ?? current.displayName,
    category: (patch.category ?? current.category) as ServiceEntryCategory,
    kind: (patch.kind ?? current.kind) as ServiceEntryKind,
    baseUrl: patch.baseUrl ?? current.baseUrl ?? undefined,
    licenseSpdx: patch.licenseSpdx ?? current.licenseSpdx ?? undefined,
    licenseClass: (patch.licenseClass ?? current.licenseClass) as ServiceLicenseClass,
    strategy: (patch.strategy ?? current.strategy) as ServiceStrategy,
    status: (patch.status ?? current.status) as ServiceEntryStatus,
    credentialRef: patch.credentialRef ?? current.credentialRef ?? undefined,
    notes: patch.notes ?? current.notes ?? undefined,
    metadataJson: patch.metadataJson ?? current.metadataJson ?? undefined,
    upstreamRepo: patch.upstreamRepo ?? current.upstreamRepo ?? undefined,
  };
  const check = validateServiceEntry(merged);
  if (!check.ok) return { ok: false, errors: check.errors };

  const saved = await db.superAdminServiceEntry.update({ where: { id: current.id }, data: check.value });
  await writeAuditEvent({
    actorUserId: actor.userId,
    action: 'super_admin.service_entry.update',
    resource: `super-admin-service:${saved.slug}`,
  });
  return { ok: true, entry: saved as ServiceEntryRecord };
}

export async function setServiceEntryStatus(
  idOrSlug: string,
  status: ServiceEntryStatus,
  actor: { userId: string; role: string },
): Promise<{ ok: true; entry: ServiceEntryRecord } | { ok: false; errors: string[] }> {
  return updateServiceEntry(idOrSlug, { status }, actor);
}

export async function deleteServiceEntry(
  idOrSlug: string,
  actor: { userId: string; role: string },
): Promise<{ ok: true; slug: string } | { ok: false; errors: string[] }> {
  if (!isSuperAdminRole(actor.role)) return { ok: false, errors: ['only super_admin / platform_super_admin may delete service entries'] };
  const current = await getServiceEntry(idOrSlug);
  if (!current) return { ok: false, errors: ['service entry not found'] };
  await db.superAdminServiceEntry.delete({ where: { id: current.id } });
  await writeAuditEvent({
    actorUserId: actor.userId,
    action: 'super_admin.service_entry.delete',
    resource: `super-admin-service:${current.slug}`,
  });
  return { ok: true, slug: current.slug };
}
