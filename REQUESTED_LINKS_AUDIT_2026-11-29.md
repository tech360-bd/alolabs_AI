# Requested Links Audit — 2026-11-29

Scope: every link in the user's latest messages. Repeated links re-confirmed, not
re-audited. Raw API data: `oss-audit-data/new-links-2026-11-29.json`.

## Verdict table

| Link | Stars | LICENSE | Verdict |
| --- | --- | --- | --- |
| sahilatahar/Code-Sync | 335 | **MIT** | **FREE — approved candidate.** Real-time collaborative code editor (rooms). Self-hostable as-is; integrate as phase-2 standalone stack behind the gateway. |
| postmill-ai/postmill-app | 355 | **AGPL-3.0** | **RESTRICTED.** Social-media management platform; strong network copyleft → clean-room reference / separately hosted instance only (`API_INTEGRATE`/`LEARN`), never vendored. |
| Alishahryar1/free-claude-code | 73,899 | AGPL (re-verified; GitHub reports NOASSERTION — LICENSE text is AGPL) | **RESTRICTED — reference only** (unchanged from 2026-11-28 audit). |
| topics/jarvis-ai | — | mixed | **Re-confirmed, no change** (previously audited 2026-11-28; the topic's members were individually adjudicated then). |

## MeiGen-AI org — 18 repositories, audited one by one

| Repo | LICENSE | Verdict |
| --- | --- | --- |
| MultiTalk | Apache-2.0 | **FREE.** Audio-driven multi-person conversation video; phase-2 media-stack candidate (GPU required). |
| InfiniteTalk | Apache-2.0 | **FREE** (already adjudicated 2026-11-28); needs a dedicated GPU worker. |
| OPSD-V | Apache-2.0 | **FREE.** Few-step auto-regression post-training research code; reference. |
| PositionIC | Apache-2.0 | **FREE.** CVPR 2026 research; reference. |
| Tool-Reflection-Bench | MIT | **FREE.** Benchmark; reference. |
| LongCat-Video-Avatar-1.5-Page / 1.6-Page | MIT | **FREE** but homepage-only repos; nothing to integrate. |
| X-Cut | AGPL-3.0 | RESTRICTED — chat-driven video editing agent; reference only. |
| PosterCraft, GenEvolve | NOASSERTION (custom research terms) | RESTRICTED — license text must be reviewed by legal before any use. |
| multi-talk, llia, LongCat-Video-Avatar, Infinite-World, PosterOmni, PosterReward, LiveVAE, .github | **no LICENSE file** | **CANNOT USE** — no grant at all. |

Net: 6 usable licenses (5 code repos + homepages), all GPU-heavy research code →
phase-2 media stack; nothing blocking this round.

## MirrorFly GitHub org — 26 repositories, audited one by one

Every repo in the org is a **sample/SDK client for MirrorFly's commercial CPaaS
control plane**:

- 20 of 26 repos have **no LICENSE file** → no grant, cannot use.
- 2 repos marked NOASSERTION (Flutter plugin/UIKIT) → custom terms, cannot use.
- 4 repos show MIT (`Mirrorfly-ios-framework`, `Mirrorfly-iosuikit-framework`,
  `MirrorflyWebrtc`, +1) — but these are **thin client wrappers that require
  MirrorFly's paid license keys and hosted service to function**. MIT on the wrapper
  does not make the *service* free.

**Org verdict: NOT FREE with self-host. Confirms the website verdict (2026-11-28):
MirrorFly is quote-based commercial software.** This is the primary
build-same-service target.

## jarvis.institute/compare/jarvis-vs-chatgpt

Marketing comparison page for a proprietary $9.99 product (verdict unchanged,
2026-11-28). No integration path; see build-same-service below.

## Build-same-service plan (per instruction: "if any issue then build same service")

For every system adjudicated not-free, license-restricted, or dependent on a paid
runtime, we build the equivalent in-project under the zero-paid policy
(`SKIP_PAID_SERVICES`, `AI_PROVIDER=local`), PostgreSQL/MySQL durability, and the
API gateway as the only entry.

| Commercial/restricted system | In-project equivalent | Blueprint (free source) | Phase |
| --- | --- | --- | --- |
| MirrorFly (IM + voice/video CPaaS) | **Self-hosted messaging service**: WebSocket/realtime chat on MySQL/PostgreSQL, exposed only via the gateway; group chat, receipts, attachments via MinIO/S3 | MirrorflyWebrtc (MIT, WebRTC glue) + existing `src/lib/realtime` + `src/lib/whatsapp` adapter contract; rasonyang `freesbc` / `cascade-realtime-gateway` / `web-sip-phone` (Apache-2.0) for the telephony leg | P1 chat → P2 calls |
| jarvis.institute assistant ($9.99) | Already covered by ALOLAS_AI: local models via LiteLLM gateway (local-general/coder/voice/embedding), agent runtime + approval gates | `src/lib/agent-runtime`, `docker-compose.selfhost-free-stack.yml` (litellm profile) | Done in-platform |
| outstand.so ($19–129/mo SaaS) | Self-hosted outreach/CRM flows on existing CRM + automation stacks (Activepieces profile) | Activepieces (MIT core), `src/lib/crm` | P2 |
| Twilio/Azure paid telephony (call-gpt, AI call-center reference repos) | Self-hosted SIP/WebRTC stack | rasonyang stack (all Apache-2.0): ai-native-callcenter, freesbc, cascade-realtime-gateway, web-sip-phone, mlx-realtime | P2 |
| postmill-app / X-Cut / free-claude-code (AGPL) | Clean-room equivalents; AGPL repos used as references only | — (clean-room discipline) | as needed |
| Collaborative editing (Code-Sync, MIT) | Integrate as-is (approved candidate) | sahilatahar/Code-Sync | P2 |

Every built equivalent gets registered in the **Super Admin "Add Anything" registry**
(this branch) as `kind: self-hosted-stack`, `strategy: REUSE`, so the dashboard shows
exactly which commercial system each internal service replaces.

## Registration of this round's verdicts into the registry (suggested seed)

| slug | licenseClass | strategy | status |
| --- | --- | --- | --- |
| `code-sync` | permissive | REUSE | pending |
| `meigen-multitalk` | permissive | REUSE | pending |
| `meigen-infinitetalk` | permissive | REUSE | pending |
| `mirrorfly-replacement-im` | permissive | REUSE | pending (build-same-service target) |
| `mirrorfly-saas` | proprietary | API_INTEGRATE | disabled (documented, not integrated) |
| `jarvis-institute` | proprietary | LEARN | disabled |
| `postmill-app` | strong-copyleft-network | API_INTEGRATE | disabled |

## Honest DoD statement

All verdicts above come from the GitHub REST API (`license` field) plus LICENSE-text
sniffing for NOASSERTION/no-license repos, captured 2026-11-29 in
`oss-audit-data/new-links-2026-11-29.json`. The build-same-service column is a plan,
not shipped code, except where marked "Done in-platform". Nothing in this document
claims a runtime deployment that has not happened.
