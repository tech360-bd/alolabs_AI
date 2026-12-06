# PR #108 — WP-1 and WP-3 patches

Both patches are unified diffs produced by `git diff --cached --binary <base>` from a throwaway index and a throwaway object store, so neither the repository index nor `.git/objects` was written. They apply with `git apply -p1` to a clean export of their base.

| Patch | Base | Base SHA | Files | Lines | sha256 |
|---|---|---|---|---|---|
| `wp-1-security-remediation.patch` | PR #108 head | `f2ea8e31b068222e8ed0cdb64862dfb584991272` | 38 (31 modified, 7 new) | 3,946 (+3,125 / −51) | `1e35f1ee436ae7c15cba0ba132d2b9c6445844549ee081559e511be449f4d3d1` |
| `wp-3-cross-spawn-dependency-fix.patch` | `main` | `99bfaf53e254a51b75def9881f2c4e6d4c6455bd` | 2 (`package.json`, `bun.lock`) | 35 (+4 / −2) | `db560ea4d887a4f13e0e5beabc5d761a921856d5570813c91c9c5f62c35c4eaf` |

## WP-1 — security remediation (base: PR #108 head)

Scope: F-01 (mutating `/api/**` gate), F-02 (nine outbound paths), F-03 (queue-service socket), F-09 (transactional setters), F-10 (database-clock session floor), F-11 (cron maintenance allowlist), typed API-auth errors, audit client, and the regression tests for the eleven Pass-2 mutation survivors.

```
# in a checkout whose HEAD is f2ea8e31b068222e8ed0cdb64862dfb584991272
git apply --check -p1 /path/to/wp-1-security-remediation.patch
git apply -p1 /path/to/wp-1-security-remediation.patch
```

```
# or, without a checkout
mkdir base && git archive f2ea8e31b068222e8ed0cdb64862dfb584991272 | tar -x -C base
cd base && git apply -p1 /path/to/wp-1-security-remediation.patch
```

## WP-3 — cross-spawn dependency fix (base: `main`)

Scope: `overrides."cross-spawn": "^7.1.2"` in `package.json` and the corresponding `bun.lock` entry (7.1.2). `package-lock.json` is not part of WP-3 and is byte-identical to `main` and to the PR head.

WP-3 is independent of WP-1: it is based on `main`, not on the PR head, so it can be landed on `main` first. `main` and the PR head have identical `package.json`, `bun.lock` and `package-lock.json` (`git diff f2ea8e3 origin/main -- package.json bun.lock package-lock.json` is empty), so the same two-file change applies to either base.

```
# in a checkout of main at 99bfaf53e254a51b75def9881f2c4e6d4c6455bd
git apply --check -p1 /path/to/wp-3-cross-spawn-dependency-fix.patch
git apply -p1 /path/to/wp-3-cross-spawn-dependency-fix.patch
bun install            # bun 1.3.4 (packageManager)
bun audit
```

```
# or, without a checkout
mkdir main && git archive 99bfaf53e254a51b75def9881f2c4e6d4c6455bd | tar -x -C main
cd main && git apply -p1 /path/to/wp-3-cross-spawn-dependency-fix.patch
```

## Notes

- Neither patch has been committed, pushed or applied to any branch. The working tree of `arena/fe339399-alolabs-ai` contains both changes as uncommitted modifications.
- The WP-1 patch is byte-identical to `docs/reviews/2026-12-04-pr108-wp1-emergency-controls.patch`, and the WP-3 patch is byte-identical to `docs/reviews/2026-12-04-pr108-wp3-cross-spawn.patch`; both were regenerated independently in this pass.
