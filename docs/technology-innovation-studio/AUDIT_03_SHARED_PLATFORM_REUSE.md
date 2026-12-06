# AUDIT_03 — Shared-Platform Reuse and Data Ownership

## Decision

Technology Innovation Studio is a domain workflow layered over existing ALO Labs capabilities. It must not create duplicate tenants, employees, agents, projects, execution engines, approval engines, artifact stores, or audit logs.

## Reuse map

| Capability | Existing source of truth | Studio use |
|---|---|---|
| Tenant/company | Existing Company and authenticated membership | `companyId` copied as tenant scope on studio records; no new tenant store |
| Generic project container | Existing Project service/model | Project creation attempts to create/link a generic project; studio model stores its ID |
| Workforce/agents | Existing Agent registry | Assignments store existing `agentId`; they do not create employees or prove availability |
| Execution/work sessions | Existing AgentSession/harness records and run infrastructure | Workspace references existing session where applicable; Studio evidence remains explicit |
| Human approvals | Existing Approval model/service | Studio approval binds exact release candidate; existing Approval id is referenced |
| Artifacts | Existing artifact store | Candidates reference checksum-verified artifact records |
| Audit | `writeAuditEvent` and the existing audit model | Privileged mutations write append-only audit events; StudioEvent is a domain timeline, not a substitute |
| Dashboard | Existing dashboard panel navigation and server pages | Lazy panel registration and a server-gated Super Admin page |

## New domain records

The 11 additive models are: `TechnologyStudioProject`, `TechnologyStudioAgentAssignment`, `TechnologyStudioConversation`, `TechnologyStudioMessage`, `TechnologyStudioTask`, `TechnologyStudioWorkspace`, `TechnologyStudioRun`, `TechnologyStudioGate`, `TechnologyStudioReleaseCandidate`, `TechnologyStudioApproval`, and `TechnologyStudioEvent`.

These records carry tenant scope and references to existing identities. They are not intended to supersede generic task/run/audit data. At this stage, some records provide workflow-specific evidence and lifecycle binding that are not present as one cohesive domain entity in the existing platform.

## Important non-goals

- No AI provider call or actual agent execution is implied by a conversation, assignment, queued run, or generated evidence placeholder.
- No third-party reference is fetched or executed.
- No release or production deployment is triggered by requesting/reviewing approval.
- No production data migration or background conversion is included.

## Reuse audit follow-up

Generated Prisma client/type verification and DB-backed integration tests remain outstanding. Any future change that duplicates generic entities or treats configured records as operational evidence requires design review.
