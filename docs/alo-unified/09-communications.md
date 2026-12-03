# 09 — Voice, SMS, WhatsApp and email

**Status:** `PARTIAL — APIs exist; provider configuration, consent, delivery and operational readiness not verified`.

## Existing routes

`src/app/api/voice/`, `src/app/api/sms/`, `src/app/api/whatsapp/`, and `src/app/api/email/`. Their existence is not proof of an active provider account, approved sender, deliverability, or regulatory compliance. No messages/calls were sent and no paid services were purchased.

## Shared communication policy

All outbound communications require an authorized actor, tenant ownership, recipient validation, consent/opt-out and suppression checks, purpose/template policy, rate limits, idempotency key, provider result and auditable delivery record. Agent-generated messages should be draft-only pending approval unless an explicitly authorized low-risk policy permits dispatch. Never treat a successful API enqueue as recipient delivery.

## Tests and operational checks

Use mocked providers to verify request signing, webhook signature validation, replay protection, idempotent processing, retry policy, opt-out handling, suppression, tenant isolation, rate caps and PII redaction. Keep inbound webhook endpoints isolated from internal trust assumptions. Verify local timezone and country-specific constraints before any production use. Live testing, recipient outreach, campaign launch, calls and WhatsApp delivery are gated actions and were not performed.