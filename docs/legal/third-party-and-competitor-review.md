# Third-party, competitor-source and license review

**Status:** `PARTIAL — inventory and preliminary source notes only; not legal advice, clearance, or approval to adopt`.
**Review date:** 2026-12-02 UTC.

## Scope and limits

This working audit covers selected competitor/provider documentation and GitHub repository metadata gathered for the ALO ecosystem research. It does not review all 40 assigned competitors, all linked repositories, contract terms, privacy notices, data-processing agreements, export controls, trademarks, patents, or complete dependency trees. Legal counsel must review before copying code, shipping a third-party SDK, making comparative marketing claims, or entering a provider contract. A public repository, an SPDX label, or a pricing page alone is not sufficient authorization.

## License/source findings

- GitHub API metadata catalogue: [`docs/alo-unified/data/github-catalog.tsv`](../alo-unified/data/github-catalog.tsv); research narrative and direct links: [`docs/alo-unified/02-competitive-research.md`](../alo-unified/02-competitive-research.md).
- Metadata for selected repositories reported permissive declared identifiers including MIT (`anomalyco/browse`, `sahilatahar/Code-Sync`, `twilio-labs/call-gpt`, `joincalldotco/Call`, `abdiraimov-otabek/dashboard-design-skill`), Apache-2.0 (`livekit/livekit`, `neondatabase/autoscaling`), AGPL-3.0 (`postmill-ai/postmill-app`), and GPL-2.0 (`obsproject/obs-studio`). These are GitHub API values, not a review of the actual license text, notices, all files, transitive dependencies, or intended use. MIT/Apache metadata is not blanket approval; AGPL/GPL material requires specific compatibility and distribution analysis.
- `NOASSERTION` or absent GitHub license metadata is **unresolved**, not permission to use. Direct README/LICENSE inspection found `activepieces/activepieces` has a root license with path-specific enterprise carve-outs (`packages/ee` and EE server paths); analyze the exact files and current license text before use. `nocobase/NocoCRM` and `nocobase/nocobase` contain a custom NocoBase License Agreement, and `directus/directus` contains Monospace Sustainable Core License v1.0 (MSCL-1.0-GPL) with eligibility/grant language in its README; commercial terms need counsel review. The repositories `perrypixel/10x-Tool-Calls`, `ripienaar/free-for-dev`, and `Alishahryar1/free-claude-code` remain unresolved from inspected metadata and require authoritative license review before use.
- Provider documentation and APIs (AI inference, CRM, communication, support, workflow, collaboration, coding and social publishing) have separate commercial terms, acceptable-use rules, data processing terms, plan restrictions, rate limits and regional availability. No provider account or agreement was reviewed and no service was activated in this work.
- Existing project dependency audits passed locally after the noted transitive updates, but this does not substitute for an SBOM, source-license review, notice compliance, or external counsel.

## Required legal/supply-chain checks before adoption

1. Identify the exact project, version, source commit and intended method of use (dependency, hosted service, copied code, model, data, logo or comparative claim).
2. Retrieve and preserve the authoritative license and notices at that version; inspect exceptions, additional terms, model/data licenses, and copyleft obligations. Review all direct and transitive dependencies.
3. Review vendor terms, privacy/DPA, subprocessors, data location/retention, training use, security commitments, breach terms, SLA, export/sanctions, permitted use, cancellation and fees. Confirm current tier and destination-specific rates.
4. Record approval, attribution/notice obligations, technical constraints, owner, expiry/re-review date and remediation plan. Maintain an inventory/SBOM and monitor changes.
5. For competitor comparisons, date and source every factual claim, use neutral measurable criteria, avoid implying affiliation or endorsement, and obtain legal review before external publication.

## Not performed

No third-party source code was copied, no private source was published, no external provider service was provisioned, no paid API was called, and no legal clearance is asserted. This document is an internal work tracker only.
