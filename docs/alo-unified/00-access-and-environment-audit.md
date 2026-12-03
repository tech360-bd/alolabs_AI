# 00 — Access and environment audit

**Status:** `PARTIAL — primary repository inspected; alo-server-lap inaccessible; external research/source inventory incomplete`
**Session date:** 2026-12-02 UTC.

## Repository and branch

- Primary repository: `tech360-bd/alolabs_AI`, default branch `main`; active working branch `arena/2a5a2925-alolabs-ai`, based on `2f724b1cd697072366ea77c8588a233380212e0a` at task start.
- The repository contains existing AI gateway, agent runtime, workers, schedulers, workflows, browser/tooling, CRM, platform/admin, governance/security, infrastructure health, and Studio foundations. Existing systems are extended rather than duplicated. A complete source-level audit of all subsystems is not done.
- `tech360-bd/ALAMINN` and `tech360-bd/ALO-LEARNING-JOURNEY-PRODUCTION` are accessible public repositories but were not fully audited here. `tech360-bd/ALO_WEB_CRM_TECH` remains unavailable/unconfirmed; do not infer it is deleted.
- GitHub CLI identity and primary-repository access were verified earlier. No push or PR was opened.

## `alo-server-lap` access and resource audit

- The SSH alias exists, but a batch-mode SSH attempt with strict host-key checking failed at name resolution (`Could not resolve hostname alo-server-lap`). No remote command ran.
- **Unknown:** live CPU/memory/disk, system services and owners, PM2/Docker, GPU/runtime access, Ollama health/models/latency, other applications and data. Historical server specifications are not treated as current.
- The only measured environment is the coding sandbox, `e2b.local`; it has 2 logical CPUs, about 3.84 GiB memory, no swap, and roughly 16.3 GiB root-filesystem free after build. This does not describe the target server. See `12-environment-inventory.md` / `.json`.
- No secrets were collected or printed; no service was restarted; no models were downloaded; no production/staging action or server mutation was attempted.

## Local development environment and verification

- Registry access permitted `npm ci --ignore-scripts` with lockfile-pinned Prisma 6.19.2. Client generation succeeded with the repository helper, and the better-sqlite3 native addon was compiled from local Node headers.
- `npm run typecheck`, `npm run lint`, full tests, adapter-configured production build, static MySQL/migration/route checks, and production-only npm audit now pass. Exact scope and warnings are in `12-test-evidence.md`.
- The build used a disposable SQLite test DB and the SQLite adapter solely for local validation. The app's production DB guard rejected SQLite during static collection as designed; the build still completed. This is not a MySQL production build or deployment check.
- Production workflow remains approval-gated. No credentials, external provider calls, paid model usage, backup/restore, migration application, or release action occurred.

## Research and evidence limits

- Preliminary official-source leads and a 542-row GitHub metadata catalog are recorded in `02-competitive-research.md`. Thirteen repositories received partial metadata/README/tree/license/manifest review. The full 40-target product, pricing, legal, security and repository review is incomplete; five original target names remain unidentified in current continuation context.
- CI log retrieval previously failed; available run summaries were used. No active-branch CI run or production deployment evidence is claimed.

## Operational guardrails

No production deployment, destructive migration, production data mutation, purchase, customer outreach/message/call, domain/DNS/critical-infrastructure change, model download, external provider activation, or publication of private source has been performed. Approval for design or implementation is not release or deployment authorization.
