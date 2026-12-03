# 08 — CRM and customer-context integration

**Status:** `PARTIAL — primary-repository CRM APIs exist; separate CRM repository access unresolved`.

## Evidence and scope

The primary repository includes `/api/crm/`. `tech360-bd/ALO_WEB_CRM_TECH` did not resolve under current GitHub access; this is an access/name-resolution blocker, not evidence the repository is absent. Do not overwrite or reconstruct that repository. The primary CRM is the current auditable implementation surface.

## Integration contract

Use stable customer/contact/account IDs and explicit ownership. AI and AgentOS may receive only the minimum CRM fields needed for the current task, with tenant authorization enforced at retrieval time. Writes are schema-validated, attributable and idempotent; bulk changes and external outreach require human review. Keep communication opt-in and respect suppression, consent, retention, and lawful basis.

## Acceptance tests before VERIFIED

- User/service cannot retrieve or mutate another tenant's accounts, contacts, notes, or activity.
- CRM API contract is documented and versioned; pagination/filtering avoid data leakage.
- Duplicate event delivery does not duplicate records/activities.
- Agent-generated CRM updates carry actor/source provenance and can be reviewed/rolled back where feasible.
- No contact exports, campaign dispatch, calls or messages occur in tests unless using isolated fixtures and fake providers.

CRM parity with the inaccessible sibling, production records, actual consent workflows and live provider integration remain `UNKNOWN`.