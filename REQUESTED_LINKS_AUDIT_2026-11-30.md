# Requested Links Audit — 2026-11-30 (free messaging-stack feasibility)

Question: is it possible to build our own messaging system of all types and get
services like domovina.ai, Jasmin, playSMS and Infobip, using free GitHub links?

## Verdict per link

| Link | What it actually is | License | Free self-host? | Verdict |
| --- | --- | --- | --- | --- |
| `https://github.com/jookies/jasmin.git` | Python SMPP/HTTP SMS gateway (Twisted; Redis DLR/billing; AMQP store-and-forward; routing filters; long/unicode SMS) | Apache-2.0 (LICENSE file; GitHub detection shows NOASSERTION) | Yes | Already registered as `jasmin-sms` (verdict `gap`: no deployment, no carrier SMSC yet) |
| `https://github.com/playsms/playsms.git` | PHP web SMS portal: bulk broadcast, routing by prefix/user, credit system, plugins; fronts Kannel, Gammu, SMS Server Tools, Jasmin | GPL-3.0 | Yes | Added as `playsms` — `reference` per license policy (no code copied, no instance deployed) |
| `https://github.com/orgs/infobip/repositories` | 122 repos — all client SDKs/examples for Infobip's proprietary CPaaS cloud; **no open-source gateway backend** | Mixed per-SDK (the service itself is paid) | No | Added as `infobip-org` — `not_applicable` (same classification as the MirrorFly org row) |
| domovina.ai | Croatian podcast/media platform (App Store listing confirms podcast transcripts/summaries); **not a messaging provider**. Its org (`domovinatv`) runs self-hosted Supabase on Coolify — itself a free-stack pattern | n/a | Its infra pattern is replicable free | Covered by existing `sms-domovina` row (`in_kind`) |

## Can we build our own "all message types" system?

- **SMS: yes, fully self-hostable.** Jasmin (gateway/SMPP) + Gammu/Kannel
  (modem/SMSC links) + playSMS (portal/routing/credits) compose a complete
  free stack equivalent in category to Infobip's SMS product. Live delivery
  still needs a real upstream: a carrier SMSC account, an SMPP provider, or an
  Android device bridge (the httpSMS pattern already adapted here).
- **WhatsApp / Viber / RCS / voice termination: not replicable from GitHub.**
  These require contracts with Meta, the platform owners and carriers; open
  source can only provide the adapter layer (Rocket.Chat, Jitsi, LiveKit —
  already in the free-stack compose for chat/calls).
- **Infobip-class features achievable in kind:** routing rules, credit
  accounting, DLR tracking, bulk broadcast, unicode/long SMS — all present as
  concepts in Jasmin/playSMS and mapped onto the existing SMS surface here.
- **Next concrete step:** enable a Jasmin container in
  `docker-compose.selfhost-free-stack.yml` (opt-in profile, fail-closed
  secrets), point `src/app/api/sms/route.ts` at it, and verify live DLR against
  a configured SMSC or device bridge before claiming delivery.

## Registry delta

- `src/lib/link-coverage/registry.ts`: +2 rows (`playsms` reference,
  `infobip-org` not_applicable); 111 → 113 rows.
- `__tests__/lib/link-coverage.test.ts`: EXPECTED_LINKS +2.
- No code, schema or workflow change; documentation-only.
