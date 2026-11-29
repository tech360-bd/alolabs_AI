# Requested Links Audit — 2026-11-29

**Scope:** this round's request: *"please confirm this are are add at super admin dasboard? https://github.com/EricTechPro/jarvis.git if no then add"*
**Method:** GitHub REST API metadata read (unauthenticated-safe, token-authenticated) on 2026-11-29 + code search across `tech360-bd/alolabs_AI` + full git-tree check of the super admin dashboard link-coverage registry.

---

## 1. Confirmation result: NOT previously added → NOW added

**Answer to the question asked: no, `EricTechPro/jarvis` was not in the super admin dashboard before this round.** Evidence of the before-state (all checked 2026-11-29 on `main` at `6ec63da2`):

| Check | Result |
|---|---|
| GitHub code search `repo:tech360-bd/alolabs_AI jarvis` | 0 hits for the EricTechPro repo |
| GitHub code search `repo:tech360-bd/alolabs_AI EricTechPro` | 0 hits |
| `src/lib/link-coverage/registry.ts` (the data source the Super Admin → Link Coverage tab renders) | Rows existed only for `topics/jarvis-ai` (row `topic-jarvis-ai`), `jarvis.cx` (row `jarvis-cx-site`) and `jarvis.institute` (row `jarvis-institute-site`) — **no `EricTechPro/jarvis` row** |
| `__tests__/lib/link-coverage.test.ts` `EXPECTED_LINKS` | No `github.com/EricTechPro/jarvis` entry |

## 2. Upstream audit — EricTechPro/jarvis

| Field | Value (GitHub API, 2026-11-29) |
|---|---|
| Repository | https://github.com/EricTechPro/jarvis.git |
| Description | "Talk to your computer like Jarvis. It sees your screen, points, draws, clicks and calls tools, all grounded in your second brain." |
| License | **AGPL-3.0** (GitHub license detection: `agpl-3.0`) |
| Stars | 151 |
| Language | JavaScript (Tauri desktop app) |
| Topics | ai-assistant, computer-use, desktop-app, local-llm, second-brain, tauri, voice-assistant |
| Created | 2026-11-22 · not a fork · not archived · actively pushed |

**Verdict: `reference` (reference-only, registered; not integrated as dependency).**

Reasoning, consistent with the standing AGPL rulings in this repo (free-claude-code = reference-only; AGPL items inside the open-webui org excluded from the free stack):

1. **License:** AGPL-3.0 is a strong copyleft license. Vendoring or linking its code into this MIT-licensed platform would impose AGPL obligations on the combined work. Per project license policy, AGPL upstream is design/feature reference only.
2. **Capability overlap:** what the upstream does (screen-grounded computer use: pointer/draw/click + tool calls, local LLM, second-brain memory) maps to first-party code that already exists here, so a port would duplicate existing subsystems:
   - `src/lib/agent-runtime/tool-loop.ts` — agent tool loop
   - `src/lib/command-agent/tools.ts` — command-agent tool surface
   - `src/lib/ai-router/command-router.ts` — command router with privacy enforcement
3. **Not free-hosting-relevant:** it is a single-user desktop app (Tauri), not a self-hostable multi-tenant service, so it does not qualify for a `docker-compose.selfhost-free-stack.yml` profile either.

## 3. What was added (this round's change set)

| File | Change |
|---|---|
| `src/lib/link-coverage/registry.ts` | New registry row `erictechpro-jarvis` (verdict `reference`, 3 evidence paths, upstreamMeta checked 2026-11-29). The Super Admin → **Link Coverage** tab renders this row; `GET /api/super-admin/link-coverage` verifies its evidence against the working tree. |
| `__tests__/lib/link-coverage.test.ts` | `EXPECTED_LINKS` gains `github.com/EricTechPro/jarvis` so the coverage test locks the row in (count + dedupe + membership). |
| `REQUESTED_LINKS_AUDIT_2026-11-29.md` | This document. |
| `CHANGELOG.md` | Dated entry appended; no existing lines modified. |

## 4. Re-confirmation of previously registered links (no action needed)

- `https://github.com/topics/jarvis-ai` — already registered (row `topic-jarvis-ai`, 2026-11-28 sweep). Not redone.
- `https://github.com/Alishahryar1/free-claude-code.git` — already registered in the 2026-11-28 sweep (`EXPECTED_LINKS` line 110). Upstream AGPL verdict stands.

## 5. DoD honesty statement

What is verified: the registry row, the test lock-in and the API/panel wiring exist in this branch, and the row's evidence paths resolve on the `main` tree (checked via the git tree API before commit). What is NOT claimed: no upstream jarvis code was run, ported or deployed, and no new runtime service was added. The row is a coverage/audit record, nothing more.
