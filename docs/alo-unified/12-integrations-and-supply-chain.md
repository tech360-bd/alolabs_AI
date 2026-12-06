# 12 — Integrations and software supply chain

**Status:** `PARTIAL — repository sources checked selectively; provider/API and legal reviews outstanding`.

## Integration rules

Use official documented APIs and currently supported SDKs. Verify provider identity, API version, scopes, data processing, data location, pricing, rate limits and webhook guarantees. Keep provider credentials server-side and scoped. Adapter failures must be visible and must not silently substitute a provider with different privacy, cost or model behavior. Do not label unconfigured integration as connected.

## Dependency and license evidence

Selected GitHub repository metadata and SPDX license values are recorded in `02-competitive-research.md` and `data/github-catalog.tsv`. The working legal review tracker is `../legal/third-party-and-competitor-review.md`. Missing SPDX metadata is unresolved, not permission to use. Strong copyleft sources (for example AGPL/GPL entries) require legal review before incorporation. Package-level licensing and transitive dependency review remain required even for apparently permissive repositories.

The root package currently uses overrides for patched transitive `ws` and `engine.io` versions; lockfile also updates `cross-spawn`. Local `npm audit --omit=dev --audit-level=moderate` and full `npm audit --audit-level=moderate` passed after remediation. Revalidate with clean install/CI on the active branch; do not assume a local audit implies upstream workflow success.

## Blocked/unknown integrations

`ALO_WEB_CRM_TECH` resolution unavailable. Sibling source repositories have not been inspected. Provider credentials, commercial accounts, contracts, and production webhook endpoints were not examined. No third-party service was activated or contacted.