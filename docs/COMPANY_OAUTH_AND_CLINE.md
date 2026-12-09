# Company OAuth connections and Cline gateway

This feature adds two tenant-aware surfaces to the existing platform:

- **Dashboard → Connected Services** starts official OAuth authorization and stores one connection per company/provider in `IntegrationCredential`.
- **Dashboard → API Keys → Create Cline key** creates one `alo_pk_…` workspace key for the existing OpenAI-compatible gateway.

OAuth tokens, refresh tokens, and Slack webhook URLs are encrypted with the existing field-encryption key. API responses expose connection metadata only; plaintext provider credentials are never returned.

## One-time ALO Labs OAuth app setup

Provider app creation and branding/redirect registration are provider-owner operations. The app does not attempt to bypass provider consoles, review, customer consent, or organization policy. Register one shared ALO Labs OAuth app per provider; customers do not create an app or copy provider API keys.

1. Set `NEXT_PUBLIC_APP_URL` to the exact public HTTPS origin in production.
2. Set a valid `ENCRYPTION_KEY` / key ring.
3. Register this exact callback URL in each shared provider app:

   ```text
   https://<public-origin>/api/company/integrations/oauth/callback
   ```

4. Store the matching shared app client ID and secret in the deployment secret manager:

   ```text
   ALO_OAUTH_GITHUB_CLIENT_ID / ALO_OAUTH_GITHUB_CLIENT_SECRET
   ALO_OAUTH_SLACK_CLIENT_ID / ALO_OAUTH_SLACK_CLIENT_SECRET
   ALO_OAUTH_GOOGLE_CLIENT_ID / ALO_OAUTH_GOOGLE_CLIENT_SECRET
   ALO_OAUTH_MICROSOFT_CLIENT_ID / ALO_OAUTH_MICROSOFT_CLIENT_SECRET
   ```

   These variables are server-only. Do not enter them into a company/customer integration form or expose them in browser code.

The Connected Services panel shows the exact callback URL and the provider-specific owner steps. Development and hosted previews use the request’s actual origin; production requires the canonical configured HTTPS origin.

## Provider behavior and unavoidable steps

| Provider | Scopes requested | Automated after consent | One-time / unavoidable steps |
| --- | --- | --- | --- |
| GitHub | `read:user` | Exchanges the code using S256 PKCE, verifies the account, stores the token encrypted, and can revoke the app grant on disconnect when no other tenant uses the same account. | Create the shared OAuth App, register its callback URL, store its shared client credentials. This connector does **not** request repository access. [GitHub OAuth Apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) |
| Slack | `incoming-webhook` | OAuth asks the workspace admin/user to choose a destination channel; Slack returns the incoming webhook URL and ALO stores it encrypted. A test-message action sends a fixed test message. | Create/configure the shared Slack app, enable Incoming Webhooks, set the callback and scope. Each workspace still authorizes the app and chooses a channel. Disconnect revokes the OAuth token where safe; uninstall the Slack app to remove the provider-issued webhook completely. [Slack Incoming Webhooks](https://api.slack.com/messaging/webhooks) |
| Google | `openid email profile` | Verifies profile identity, requests offline access, stores the token encrypted, and revokes the token grant on disconnect when no other tenant uses the same account. | Create a Web OAuth client, configure branding/consent and the exact redirect URI; complete Google verification if required for production. No Gmail, Drive, Calendar, or other Google data scope is requested. [Google Web Server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) |
| Microsoft | `openid profile email offline_access` | Verifies profile identity and stores the token encrypted. | Register a shared Entra app, choose supported account types, configure the exact Web redirect URI, and obtain admin consent only when tenant policy requires it. No Microsoft 365 data scope is requested. Disconnect removes ALO’s local copy; the available session-revocation API is user-wide, so the app deliberately does not invoke it for one connector. [Entra app registration](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app) · [revokeSignInSessions](https://learn.microsoft.com/en-us/graph/api/user-revokesigninsessions?view=graph-rest-1.0) |

OAuth start binds a one-use state to the company, initiating admin, callback URI, browser nonce, and PKCE verifier. State is encrypted at rest; its database key is a digest. The callback consumes state atomically, verifies the HttpOnly/SameSite cookie, rechecks current company-admin membership, exchanges the code server-side, and persists tokens with field encryption. Slack webhook URLs are validated against the fixed `https://hooks.slack.com` origin before storage or use.

This connector is intentionally honest about capability: GitHub/Google/Microsoft currently link identity/profile only; profile linking does not grant repository, mail, calendar, file, or directory data APIs. Additional data integrations require separately reviewed minimum scopes and provider-specific API adapters.

## Cline setup

Cline’s OpenAI Compatible provider needs a Base URL, API key, and model ID. Use the ALO Labs OpenAI-compatible API base:

```text
https://<public-origin>/api/v1/gateway/openai/v1
```

Then in Cline select **OpenAI Compatible**, paste the one-time-revealed ALO Labs key, and choose a model returned by `GET /models`. Cline documents this provider configuration shape in [OpenAI Compatible](https://docs.cline.bot/provider-config/openai-compatible).

The **Create Cline key** button creates one workspace-wide key with the minimum scopes:

- `models:read` for `GET /models`
- `ai:chat` for `POST /chat/completions`

It is a gateway key, not an OpenAI/GitHub/Google/other provider key. The model list is an OpenAI-shaped intersection of live command-router deployments and company-authorized models. Every completion is routed through the existing company AI service, which still checks configured providers, model permissions, external-processing consent, paid/free policy, budgets, and rate limits. A key does not create provider entitlements. If no eligible model is configured, the list is empty or the request is refused.

Project-scoped keys are rejected by company-wide protocol gateway routes because the existing company AI router does not provide project-level model routing. Use the workspace-wide Cline preset, or add a dedicated project-routing layer before supporting project-scoped IDE keys.

The OpenAI Chat Completions gateway supports non-streaming tool calls. For streamed requests that include tools, it buffers the normalized provider completion and emits a valid OpenAI SSE tool-call response; this preserves tool calls because the internal provider stream abstraction does not guarantee incremental tool-call deltas. Text-only streaming remains incremental.
