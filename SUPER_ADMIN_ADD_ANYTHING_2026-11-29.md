# Super Admin "Add Anything" Service Registry — 2026-11-29

## What was requested

> "super admin dashboard have this type of option then can add anything"

The super admin dashboard must let a super admin add **any** system — any open-source
project, self-hosted stack, SaaS API, connector or custom internal service — from one
screen, while the platform's non-negotiable rules keep holding (free/self-host first,
zero paid services, PostgreSQL/MySQL durability, API gateway as the single entry,
human approval for AI self-edits).

## What was built (this branch)

A single, fail-closed write path for "add anything", plus a super-admin-only UI.

| Layer | File | Role |
| --- | --- | --- |
| Data model | `prisma/schema.prisma`, `prisma/schema.mysql.prisma` — `SuperAdminServiceEntry` | slug, displayName, category, kind, baseUrl, licenseSpdx, licenseClass, strategy, status, credentialRef, notes, metadataJson, upstreamRepo, createdBy, timestamps |
| Migration | `prisma/migrations/mysql/20261129_super_admin_service_registry.sql` (+ paired `_rollback.sql`) | additive `CREATE TABLE IF NOT EXISTS`, utf8mb4, mirrors the Prisma model column-for-column |
| Core library | `src/lib/super-admin/service-registry.ts` | pure validation (`validateServiceEntry`), DB CRUD (`addServiceEntry`, `listServiceEntries`, `getServiceEntry`, `updateServiceEntry`, `setServiceEntryStatus`, `deleteServiceEntry`), audit events on every mutation |
| API | `src/app/api/super-admin/services/route.ts` (GET/POST), `src/app/api/super-admin/services/[id]/route.ts` (GET/PATCH/DELETE) | `requireRole('super_admin', 'platform_super_admin')`, JSON errors, 400 with per-field errors on validation failure |
| Dashboard UI | `src/app/dashboard/super-admin/services/page.tsx` + `src/components/dashboard/super-admin-services.tsx` | server-side role gate (redirect `/access-denied` for non-super-admins), add/update form, registry table with activate/disable/delete |
| Tests | `__tests__/unit/super-admin-service-registry.test.ts` | the executable license policy and input contract (no DB, no network) |

## The rules that make "add anything" safe

1. **One write path.** Only the registry lib can create/update/delete rows; the API
   routes and the UI both go through it. Every mutation writes an audit event
   (`super_admin.service_entry.create|update|delete`).
2. **Executable license policy** (same contract as `src/lib/integrations/registry.ts`):
   - `strategy: AVOID` → registration **rejected outright**.
   - `REUSE` allowed only for `permissive` / `weak-copyleft` licenses.
   - `strong-copyleft-network`, `strong-copyleft-process`, `source-available`,
     `custom-model-license`, `proprietary` → must be `API_INTEGRATE` (connect to a
     separately hosted instance) or `LEARN` (clean-room reference only).
   - This is enforced in `validateServiceEntry` **and** covered by unit tests.
3. **No raw secrets.** `credentialRef` stores a *reference* (e.g.
   `secret-manager:my-im-key`); values that look like raw keys (`sk-…`, `Bearer …`,
   `api_key=…`, `password=…`) are rejected.
4. **Internal hostnames are allowed on purpose.** `baseUrl` gets a structural check
   (absolute http/https URL, length-capped) but **no DNS resolution** — a super admin
   must be able to register `http://litellm:4000` or a docker-network alias. Runtime
   traffic still goes through the adapter layer, which applies the SSRF guard
   (`src/lib/security/ssrf.ts`).
5. **Super-admin only, twice.** The page redirects non-super-admins before rendering;
   every API call re-checks `requireRole('super_admin', 'platform_super_admin')`.
6. **Idempotent by slug.** Re-adding an existing slug updates the entry in place, so
   importing a list of systems twice cannot duplicate anything.

## API usage

```bash
# List
curl -H "Authorization: Bearer $TOKEN" https://<host>/api/super-admin/services

# Add any system (example: a self-hosted replacement IM, permissive license)
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  https://<host>/api/super-admin/services \
  -d '{
    "slug": "selfhost-im",
    "displayName": "Self-hosted IM (MirrorFly replacement)",
    "category": "messaging",
    "kind": "self-hosted-stack",
    "baseUrl": "http://selfhost-im:8000",
    "licenseSpdx": "Apache-2.0",
    "licenseClass": "permissive",
    "strategy": "REUSE",
    "credentialRef": "secret-manager:selfhost-im-key"
  }'
# -> 201 { "entry": {...}, "created": true }
# Re-posting the same slug -> 200, entry updated in place.

# Validate-failure example: proprietary + REUSE
# -> 400 { "error": "Validation failed", "errors": ["strategy REUSE is not allowed for licenseClass \"proprietary\": ..."] }
```

## How this connects to the free/self-host program

- The registry rows are the **declared intent**; the compose stacks under
  `docker-compose.selfhost-free-stack.yml` (PR #90) and future integration branches
  are the **realization**. An entry stays `pending` until its stack actually runs.
- Systems audited as non-free (MirrorFly SaaS, jarvis.institute, outstand.so) are
  registered as `API_INTEGRATE`/`LEARN` or simply not registered — and their
  equivalents are **built in-project** instead (see
  `REQUESTED_LINKS_AUDIT_2026-11-29.md`, § build-same-service plan).

## Honest definition-of-done statement

Delivered and verified in this branch: schema + additive MySQL migration, validation
and CRUD library, two API routes, dashboard page + manager UI, unit tests for the
whole validation contract, documentation. **Not yet done / not claimed**: no live
MySQL/production migration has been executed, and the dashboard page has not been
exercised against a running instance. Enabling it in an environment requires
`prisma db push` (dev/SQLite) or applying the MySQL migration, plus a session of a
`super_admin`/`platform_super_admin` user.
