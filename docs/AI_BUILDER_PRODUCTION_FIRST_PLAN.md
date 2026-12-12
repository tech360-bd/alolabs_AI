# ALO Labs AgentOS — Production-First Complete AI Automation

## Mission

Upgrade the existing ALO Labs AgentOS into a complete,
secure, resource-aware, autonomous AI Automation Operating System.

Do not create a second project, duplicate framework, or replacement application.

## Existing Production Environment

Repository: tech360-bd/alolabs_AI
Project: /home/alamin/alolabs-projects/alolabs_AI
PM2 application: alolabs-agentos
Port: 3011
Database: MySQL alolabs_ai
Latest synchronized commit:
5ebc53f769aae9ea2b04242f901c940bcda624e7

Existing production Build ID:
ZCV-SsIIxQvqlubb3Hzks

Existing health endpoint:
http://127.0.0.1:3011/api/health

Existing health report:
- Companies: 1
- Agents: 2004
- Skills: 10008
- Departments: 100
- Workflows: 1
- Agent runs: 0
- Skill runs: 0
- Workflow runs: 0
- Usage logs: 0

Important: These counts do not prove actual operational agent execution.

## Phase 1 — Inspect Existing Production

Inspect the actual running application, process tree, PM2,
build, database, Nginx, environment, deployment scripts,
API routes, services, integrations and existing configuration.

Compare:
- GitHub latest source
- Local source
- Existing production build
- Actual running production process

Inspect all untracked files before integration:
- deploy/nginx-central-platform.conf
- scripts/sync-from-github.sh
- services/
- src/lib/central-platform/

Preserve all existing files, local changes, secrets,
databases, uploads and production configuration.

Never use git reset --hard, git clean, destructive overwrite,
or another project directory.

## Phase 2 — Latest Source Production Release

Build the latest source in an isolated immutable release
directory, not over the running production build.

Validate:
- Dependencies
- TypeScript
- Next.js build
- Standalone packaging
- Service builds
- Database compatibility
- Migration safety
- Authentication and authorization
- Critical APIs
- Security
- Production runtime compatibility

Back up production data before any approved database mutation.

Inspect existing deployment scripts and confirm the real
production path before using them.

Deploy the validated release into the existing PM2 application.

Preserve:
- PM2 identity
- Port 3011
- Existing database
- Environment variables
- Nginx configuration
- Existing domain
- Authentication and tenant isolation

Verify the deployed commit, release ID, Build ID, process,
HTTP health, database, public domain and critical APIs.

Keep rollback ready. If release validation fails, restore
the previous known-good release and verify recovery.

## Phase 3 — Production Audit

After latest source is LIVE, audit the actual running system.

Inspect:
- Super Admin Control Center
- AI agents and managers
- 100 departments
- Skills and workforce registry
- AI Gateway and Ollama
- Task orchestration
- Durable queue and scheduler
- Workflow engine
- GitHub and external integrations
- Browser automation
- Digital Human and voice
- Security Engine
- Audit logs
- Database and migrations
- CPU, RAM and worker usage
- Public WebChat isolation

Classify each feature:
1. Production verified
2. Implemented but inactive
3. Partially implemented
4. Missing
5. Broken
6. Security risk
7. Duplicate

Investigate why agent counts are high while execution
history and usage logs are zero.

Never report mock activity as real execution.

## Phase 4 — Complete AI Automation Implementation

Extend existing architecture with:

1. Super Admin-only central control.
2. AI CEO, department managers and specialized employees.
3. Real task assignment and delegation.
4. Persistent task queue.
5. Reliable worker orchestration.
6. Retry, timeout, locking and dead-letter handling.
7. Multi-agent collaboration.
8. Independent AI QA.
9. URECE repository intelligence.
10. Controlled code modification and test generation.
11. Security Engine and per-run capability permissions.
12. Human approval for sensitive operations.
13. Unified ALO AI Gateway.
14. Free-first local Ollama inference.
15. No paid AI API fallback.
16. Event-driven and scheduled workflows.
17. Browser, API, webhook and GitHub automation.
18. Execution logs and artifact provenance.
19. CPU/RAM-aware worker management.
20. Digital Human integration using existing services.
21. Strict separation of public WebChat and Super Admin.
22. Monitoring, recovery and security audit trails.

Do not introduce duplicate frameworks, databases,
agent registries, APIs or orchestration systems.

## Phase 5 — Real End-to-End Testing

Verify actual workflows:

- Super Admin creates a task.
- Manager assigns it to an agent.
- Agent executes an authorized action.
- Independent QA verifies the result.
- Execution history is persisted.
- Sensitive actions require approval.
- Failed tasks retry safely.
- Dashboard reflects real backend state.
- Workers recover without losing tasks.

Run integration, security, regression, database,
API and browser tests.

Record all failures honestly.

## Phase 6 — Final Production Release

Deploy the completed implementation only after validation.

Verify:
- Production URL
- HTTP status
- PM2 status
- Actual running process
- Commit SHA
- Release ID
- Build ID
- Database state
- Agent execution evidence
- Workflow execution evidence
- Security results
- Test results
- CPU and RAM
- Rollback readiness

## Strict Rules

- Use the existing canonical project only.
- Do not delete or reset untracked files.
- Do not overwrite production secrets.
- No paid AI APIs.
- No fake agent activity.
- No unreviewed destructive migrations.
- No unvalidated production deployment.
- No silent removal of existing functionality.
- No fabricated completion reports.
- Preserve existing ALO infrastructure.

## Execution Order

Execute in this order:

1. Inspect current Production.
2. Integrate latest GitHub source.
3. Build and validate isolated release.
4. Deploy latest source to existing Production.
5. Verify LIVE deployment.
6. Audit the actual LIVE system.
7. Implement missing AI Automation capabilities.
8. Run end-to-end and security tests.
9. Deploy the completed system.
10. Provide evidence-based final acceptance report.

Do not stop after writing a plan.
Do not ask the user to repeat Git synchronization already completed.
