# Cloud + Private Deployment

**Scope:** the deployment factory — hosted cloud, and private/on-premise with local
model serving (Ollama, vLLM, LocalAI, LM Studio).
**Status:** configuration and runbooks exist and are validated by static gates.
**No isolated end-to-end acceptance run was executed.** Per the directive, this
document therefore does **not** claim private deployment is "complete".

---

## 1. What "private" means here

Private deployment means the customer's inference never leaves their network. That has
two consequences the architecture must satisfy:

1. **No model traffic to a third party.** Every model call resolves to a
   customer-controlled endpoint.
2. **No telemetry, licence check, or "phone home" that carries customer data.** An
   air-gapped install must not fail because an external service is unreachable.

Consequence 2 is why the repository contains an air-gapped Prisma generate path
(`scripts/dev-generate-client.sh`) and an air-gapped schema push
(`scripts/sqlite-push.ts`) instead of assuming `binaries.prisma.sh` is reachable. That
was built for CI, and it happens to be exactly what an air-gapped install needs.

---

## 2. Local model providers — all four are real entries

These are not placeholders; all four are first-class kinds in
`src/lib/ai-provider-catalog.ts`, with base URLs, documentation hosts and
`apiKeyRequired: false` / `local: true`:

| Kind | Label | Default endpoint | Notes |
|---|---|---|---|
| `ollama` | Ollama local | `http://localhost:11434/v1` | OpenAI-compatible; also wired in `docker-compose.inference.yml` |
| `vllm` | vLLM (self-hosted) | `http://localhost:8000/v1` | OpenAI-compatible server |
| `localai` | LocalAI (self-hosted) | `http://localhost:8080/v1` | OpenAI-compatible |
| `lm-studio` | LM Studio local server | `http://localhost:1234/v1` | Desktop/server local |

Because all four expose an OpenAI-compatible `/v1` surface, the gateway does not need a
provider-specific code path per kind — which is what makes four providers maintainable
rather than four forks.

**Local-first routing.** `src/lib/ai-router/` honours local-first ordering and a
free-only mode (`free-only-mode.ts`). Remote providers are considered only when an
administrator has explicitly allowed it: `/api/v1/platform/chat` passes
`allowRemote: process.env.ALO_ALLOW_REMOTE_MODELS === 'true'`, and the engine enforces
the rule rather than the route, so there is a single audit point. A private deployment
leaves that unset.

---

## 3. Composed layouts

| File | Purpose |
|---|---|
| `docker-compose.yml` | Base application stack |
| `docker-compose.inference.yml` | Adds Ollama (×2 for parallel serving), Qdrant, MySQL, n8n |
| `docker-compose.capacity.yml` | Capacity overrides for app, redis, qdrant, minio, caddy, prometheus, grafana, mariadb, queue-service, realtime-service |

`scripts/validate-compose.mjs` cross-checks these without Docker: phantom services,
broken `depends_on` targets, app-port drift, unreachable Caddy upstreams. Current
result:

```
validate-compose: 10 capacity overrides [app, redis, qdrant, minio, caddy,
                  prometheus, grafana, mariadb, queue-service, realtime-service]
validate-compose: OK — port contract 3011 consistent, no phantom services,
                  all bind mounts present
```

The port contract (`3011`) is enforced across compose, Dockerfile, healthcheck and CI.
That matters more than it sounds: a port drift between compose and Caddy is a
deployment that serves 502s while every container reports healthy.

---

## 4. Data services in the private stack

| Service | Role | Private-mode note |
|---|---|---|
| MySQL/MariaDB 8.4 | primary datastore | **Mandatory in production**; SQLite is local/CI only |
| Qdrant | vectors + HNSW | knowledge/RAG stays on-premise |
| MinIO | object store | replaces S3 so no bucket leaves the network |
| Redis | shared rate limiter, queues | required for correct rate limiting (§6) |
| Caddy | TLS termination | upstream must match `3011` |

**SQLite is not a production datastore here.** `NODE_ENV=production` requires
MySQL/MariaDB. This is enforced, not merely documented.

---

## 5. Production safety properties

These exist so that "deploy" cannot quietly become "destroy".

| Property | Mechanism |
|---|---|
| No destructive migrations | Reversible paired migrations; no DDL that drops columns/tables forward (`check-migrations.mjs`) |
| Explicit migration authorization | `deploy.yml` requires `migrations_approved: true` (default `false`) |
| Explicit deploy confirmation | `deploy.yml` requires `confirm_production_deploy: true` (default `false`) |
| Host pinning | `PRODUCTION_HOST_FINGERPRINT` must match `^SHA256:[A-Za-z0-9+/]{43}$` in the deploy job itself |
| No world-writable staging | Deploy refuses a pre-existing `/tmp/alo-deploy-<run>` path, including a dangling symlink |
| Pinned actions | All 48 action references SHA-pinned (`validate-workflow-security.mjs`) |
| Least privilege | `permissions:` block on every workflow |
| No dev defaults in prod | `validate-production-secrets.sh` runs before deploy |
| No `db push` in production | Corrected in `DEPLOYMENT.md` §16.4 |

The `/tmp` check deserves a note because it is the kind of thing an audit looks for: the
deploy jobs copy scripts to `/tmp` and then run them with `sudo`. If another local user
pre-created that path as a symlink to `/etc`, the copy would follow it and the
subsequent `chmod 700` + `sudo bash` would operate on attacker-influenced files. The
workflow creates the directory `0700` itself and fails if anything already exists.

---

## 6. Rate limiting in a private deployment

The rate limiter has a documented in-process fallback so the platform runs without
Redis in development. **In a private production deployment Redis is required**, because
the fallback is per-process: with N app instances a customer gets `limit × N`, and
counters vanish on restart. This is stated here because a private deployment is exactly
where someone is most likely to omit Redis — the fallback makes the omission silent.

Credential-verifying and paid-resource callers fail **closed** when Redis is configured
but unreachable, so an outage cannot become an unbounded credential oracle.

---

## 7. What was NOT verified — read before calling this complete

The directive is explicit: *"no 'complete' claim without a real isolated acceptance
run."* So:

| Claim | State |
|---|---|
| Provider catalogue entries for all four local kinds | **PASS** — real code, real URLs |
| Compose layouts are internally consistent | **PASS** — `validate-compose.mjs` |
| Private stack boots and serves an inference request end-to-end | **NOT VERIFIED** — no run executed |
| Air-gapped install (no external network) | **NOT VERIFIED** — the pieces exist (offline Prisma generate/push) but no air-gapped install was performed |
| Local model quality / latency | **NOT VERIFIED** — no benchmark run |
| Ollama responding through the gateway in this stack | **NOT VERIFIED** — no Docker in this environment |

Why not: this environment has no Docker daemon, 3.9 GB RAM / 2 cores / no swap, and
egress restricted to package registries and GitHub. Model weights cannot be pulled and
cannot fit. This is an environment limit, not a design gap — but the distinction is only
worth stating if the consequence is stated too: **private deployment is configured and
statically validated, not proven.**

---

## 8. Status

| Item | Status |
|---|---|
| Ollama / vLLM / LocalAI / LM Studio provider entries | **PASS** |
| Local-first routing, remote gated by explicit admin env | **PASS** |
| Compose consistency + port contract | **PASS** |
| MySQL mandatory in production (SQLite not prod) | **PASS** |
| Reversible migrations + explicit authorization | **PASS** |
| Deploy host pin, safe staging, pinned actions | **PASS** |
| Air-gapped tooling present | **PASS** |
| Private stack end-to-end acceptance run | **NOT STARTED** |
| Air-gapped install performed | **NOT STARTED** |
| Docker image built from a bun lockfile | **NOT STARTED** (bun absent) |
