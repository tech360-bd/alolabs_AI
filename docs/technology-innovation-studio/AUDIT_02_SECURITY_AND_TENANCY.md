# AUDIT_02 — Security, Authorization, and Tenant Boundaries

## Trust boundaries

1. **Browser to API:** all studio endpoints are under `/api/super-admin/technology-studio/**`, not the public proxy allowlist. Each route calls the shared `requireStudioActor()` guard. The guard uses existing `requireRole('super_admin', 'platform_super_admin')`, checks the normalized Super Admin role, and requires company context from the authenticated session. Client-provided company IDs are not used as authority.
2. **API to database:** service queries are scoped by `companyId` and project identity. Resource IDs are resolved within the actor tenant before mutation. This must be confirmed by continued review/tests as new routes are added.
3. **Application to source/reference URLs:** reference/repository URLs are syntax-validated as HTTPS with the existing SSRF syntax policy. Reference analysis records metadata and does not fetch, clone, or execute third-party code.
4. **Verification execution:** arbitrary client command strings are rejected. Only a server-owned allowlist (`git_status`, `git_diff_check`, `node_syntax`) is eligible, in a temporary `/tmp/alo-sandboxes` directory with exclusive creation, owner/mode and symlink-path checks, a minimal child environment, time/output caps, persisted evidence, redaction, and cleanup. No arbitrary test runner is exposed because it would execute untrusted code. This is not a hardened multi-tenant container runtime or network-isolated process; deployment operators must verify host filesystem and process isolation before enabling real workloads.
5. **Release approval:** approval binds tenant, project, candidate, commit, artifact id/checksum, deployment target, and canonical plan hash. Review rechecks binding and evidence. The feature does not perform production deployment.

## Threats and controls

| Threat | Control in slice | Residual / evidence gap |
|---|---|---|
| Cross-tenant IDOR | Session-derived tenant; tenant predicates in services | No DB-backed cross-tenant integration test yet |
| Non-Super Admin calls | Shared role guard and guarded server page | Needs route tests against real auth middleware/session fixtures |
| SSRF through reference URL | HTTPS syntax validation and existing SSRF checks | URL is recorded only; future fetcher must use redirect/DNS/IP revalidation |
| Shell injection | No command field accepted; enum-selected steps and fixed executable args | Host-level isolation and installed tool versions not verified |
| Secret leakage | child process gets a minimal environment allowlist; output caps and common-token redaction before persistence | Redaction is heuristic, not comprehensive; adversarial tests and host-secret review remain required |
| Approval replay / mutation | exact binding hash, checksum and gate recheck; material changes invalidate | Concurrency/transaction behavior needs DB-backed testing |
| False operational claims | configured assignment and absent evidence remain not verified; conversation notes no AI execution | No real agent dispatch is implemented |
| Accidental deployment | approval response explicitly says `deploymentExecuted: false`; no deploy executor | External deployment systems and credentials were not inspected |

## Security posture decision

The security design is **fail-closed by intent**, but does not yet qualify for production use. Production readiness requires independent review of tenant-scoped query paths, concurrency, sandbox isolation, secret scrubbing, and database migration behavior. No production configuration or credential inspection occurred.
