# 10 — Workspace, developer, media and CloudOS modules

**Status:** `PARTIAL — primary platform provides workspace/project/key primitives; cross-product modules require discovery`.

## Current evidence

`src/lib/platform/workspaces.ts` implements workspace/project/API-key creation and key rotation/revocation; platform routes expose workspace, model, usage and key surfaces. Existing repository inventory includes media/diagram/design functionality and service/build scripts. The exact boundaries, deployments and access for workspace, developer tooling, media stack and CloudOS products have not been established from available source evidence.

## Integration approach

Expose shared identity and authorization through stable service/API contracts. Keep media assets in approved storage, with tenant-safe object keys, lifecycle/retention controls and signed access. Developer integrations use scoped, revocable credentials and audit. CloudOS/infra functions are control-plane operations: require explicit scoped roles, approval and change plan; no arbitrary command execution or automatic production change.

## Verification required

- Workspace/project isolation and API-key lifecycle across session, key and service principals.
- Storage authorization, upload type/size validation, malware scanning policy, retention and signed URL expiry.
- Developer webhooks/OAuth scopes, signature and replay validation, secret rotation and uninstall cleanup.
- CloudOS plan/apply separation, resource allowlists, approval, drift detection and rollback evidence.
- Media generation provider/licensing/cost/retention and safety checks, with explicit unavailable status when unconfigured.

No external resource was provisioned, media paid API called, key created for a real customer, or CloudOS change applied in this audit.