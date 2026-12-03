# Technology Innovation Studio — current authorization contract and acceptance matrix

**Status:** The supported model is platform Super Admin plus an authenticated company context. No tenant-facing Studio role model is implemented or asserted.

## Contract

Each Studio API route calls `requireStudioActor()` from `src/lib/technology-studio/api-guard.ts` before service operations. The guard:

1. Resolves the authenticated, active internal user through the existing session/auth layer.
2. Requires platform role `super_admin` or `platform_super_admin`, then confirms it with `isSuperAdminRole`.
3. Requires an explicit or unambiguous authenticated `companyId`; the guard does not accept company scope from a JSON body or query parameter.
4. Passes only `{ userId, role, companyId }` to Studio services. Service queries and writes must remain scoped to that company.
5. Re-resolves current membership/session and role state through the existing auth path; removing membership, revoking the session, deactivating the user, or changing the platform role must deny a stale token.

An ordinary company membership role does not confer Studio access. The implementation does not expose Studio Owner/Admin/Manager/Developer/Member/Viewer permissions. Do not infer them from global `Role`/`Permission` models or the `CompanyRole.permissions` JSON field. No new authorization engine or duplicate RBAC implementation is introduced.

## Acceptance matrix

| Principal/request | Expected result | Evidence |
|---|---:|---|
| No valid session / unauthenticated direct API call | 401 | `security.integration.test.ts` — newly added direct route acceptance case |
| Authenticated internal user without either supported Super Admin role | 403 | Direct route acceptance case; existing membership-role table also checks owner/admin/manager/operator/employee do not elevate |
| Super Admin session without company context when multiple memberships make selection ambiguous | 403 | Direct route acceptance case; guard unit test covers no context |
| `super_admin` or `platform_super_admin` with valid selected company context | 200/operation-specific success | Direct route acceptance case and existing project API setup |
| Valid Super Admin selects tenant A and directly requests tenant B project/child resources | 404, no data disclosure or mutation | Existing project/workspace/run/event/candidate API isolation assertions |
| Valid Super Admin selects tenant A and requests tenant B artifact or links it to A | 403/404; no link or data disclosure | Existing artifact and release-candidate route assertions |
| Membership removed while token remains otherwise valid | 401/denied | Existing stale-session membership test |
| Session revoked while token remains otherwise valid | 401 | Existing session revocation test |
| Platform role downgraded while session remains otherwise valid | 403 | Existing current-role reevaluation test |
| UI bypass / direct backend request | Same backend policy as above | Tests invoke route handlers directly; UI state is not treated as authorization |

The exact endpoint may return an operation-specific status for a valid Super Admin; the invariant is that authorization is resolved on the backend before resource access.

## Test command and limits

Run locally with the isolated temporary SQLite fixture:

```sh
PRISMA_SQLITE_ADAPTER=1 npm test -- --run src/__tests__/technology-studio/security.integration.test.ts src/__tests__/technology-studio/api-guard.test.ts --reporter=dot
```

The tests verify route authorization, tenant boundaries, membership removal, revoked sessions and direct calls against disposable SQLite. The dedicated disposable MySQL workflow tests the schema/migration and tenant-scoped Prisma persistence, but it does **not** claim to run this SQLite-oriented API-auth fixture against MySQL. No MySQL workflow run has yet occurred for the unpushed active branch.
