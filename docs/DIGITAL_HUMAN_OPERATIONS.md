# ALO Digital Human — operations and acceptance

**Updated:** 2026-12-06
**Release status: BLOCKED.** The existing tenant-scoped ASR/chat/TTS session path now has optional provider-timed viseme playback and explicit Bangla, English, and mixed-language routing. The approved Pixiv VRM sample was loaded in Chromium as a **temporary local-only test instrument**; all 54 humanoid mappings, 57 morph names, five vowel presets, blink, gaze, and five emotion transitions were exercised. The sample is not the production character and lacks a jaw plus ten custom consonant/closure visemes. No real speech provider or provider phoneme timing was available, and no production/staging acceptance occurred. See the acceptance table; do not describe this as production-ready bilingual speech or lip-sync.

## Architecture and ownership

The Digital Human reuses the platform's existing services; it does not introduce a second ASR, TTS, AI gateway, or conversation store.

| Responsibility | Existing path reused | Digital Human path |
|---|---|---|
| ASR | `src/lib/voice/asr-service.ts`, registered speech adapters | `POST /api/digital-human/asr` stores a bounded temporary upload under the authenticated company, runs the existing ASR job and best-effort removes the temporary audio |
| AI reply | `executeCompanyAIChat` in `src/lib/multi-tenant-ai/service.ts` | `POST /api/chat` with `conversationId`, `digitalHumanSequence`, and `speechLanguage`; uses the company's existing provider/policy routing |
| TTS | `runTtsJob` in `src/lib/voice/tts-service.ts` | `POST /api/voice/tts` followed by tenant-authorized audio retrieval from the existing storage API |
| Conversation and durable state | Existing `Conversation` / `ConversationMessage` records | `src/lib/digital-human/session-store.ts` stores a deterministic private session, monotonic turn ledger, lifecycle events, user/agent messages, and failures in those records; no schema migration was added |
| Facial animation | Three.js stage and loaded character | `src/lib/digital-human/facial-animation-adapter.ts` defines timed morph/viseme commands; `src/lib/digital-human/vrm-runtime.ts` binds the loaded VRM 1.0 expression manager, morph targets, optional jaw/look-at, blink, emotion and disposal; `three-avatar-stage.tsx` defaults to the generic adapter for the current GLB and accepts an explicit `.vrm` URL |

The deterministic session identifier is derived from both the authenticated `companyId` and `userId`; every store operation rechecks both. A guessed or foreign session returns not-found. Turn sequence claims and transitions use database transactions and compare-and-set updates. A turn cannot complete without a `completed`, non-simulated TTS job with an output key owned by the same tenant.

### Lifecycle

`ready → capturing → processing → awaiting_tts → completed` is the success path. `failed`, `cancelled`, and `recovered` are terminal states for a sequence; a new turn must claim the next sequence. The API is `GET|POST /api/digital-human/session`:

- `open` returns the caller's one private session.
- `start` requires `expectedSequence` and the language.
- `heartbeat` renews an in-flight lease; the browser currently sends it every 25 seconds.
- `cancel` stops local browser capture/playback and records a durable cancellation where the server can commit it. Browser abort is best-effort for upstream AI work; a non-cooperative provider may finish or be billed, but its late reply cannot commit over a cancelled/recovered sequence.
- `recover` only marks a turn recovered after **90 seconds without a heartbeat**. A recent live turn returns `409 TURN_STILL_ACTIVE`. Reopening a session does not steal a live turn.
- `fail` stores a bounded allowlisted failure code; `complete` requires the tenant-owned completed TTS job ID.

Ledger metadata is private application state in `ConversationMessage` records and is filtered from conversation GET responses. Database maintenance/retention must preserve the Digital Human orchestrator ledger and event records for the same lifetime as the conversation; no separate cleanup job is implemented here.

### Speech and facial behavior

- Browser capture is a bounded, maximum-30-second `MediaRecorder` upload, not streaming ASR. The UI offers `bn-BD`, `en-US`, and `bn-en` (mixed Bangla-English). `bn-en` is passed through the existing ASR and TTS routes, while the existing AI gateway is prompted to preserve natural code-switching. Providers must explicitly declare `bn-en`; a Bangla-only declaration does not pass the mixed-language engine gate. This enables routing but does not prove mixed-language provider quality. Speech remains capped at 4,000 characters before the AI gateway. The browser labels a transcript as real only after the ASR route returns provider output; saved text is explicitly labeled as saved user content.
- The facial adapter contract targets `alo-vrm1-full-viseme-v1`: all 15 viseme channels (`sil`, `pp`, `ff`, `th`, `dd`, `kk`, `ch`, `ss`, `nn`, `rr`, `aa`, `ih`, `ou`, `ee`, `oh`), a jaw, blink, gaze, and the five VRM 1.0 emotional presets with transitions. VRM 1.0 supplies the five vowel presets; the ten consonant/closure channels must be authored as custom expressions. The inventory reports structural coverage only—it does not establish asset rights, sculpt quality, runtime behavior, or production approval.
- `facial-animation-adapter.ts` accepts supplied ARPAbet/IPA tokens; `phoneme-playback.ts` schedules validated, non-overlapping provider timings against the HTML audio clock, clears the mouth for unsupported consonants, and stops on interruption/completion. The HTTP TTS adapter consumes optional `X-ALO-Phoneme-Timings` JSON-array and `X-ALO-Audio-Duration-Ms` response headers. These are ALO extensions, not standard OpenAI-compatible/Piper responses. Missing/malformed metadata disables synchronized frames; no phone timestamps are inferred from text or RMS. RMS remains jaw-amplitude only, not phoneme-aligned lip-sync. No real provider has returned timing data in this workspace.
- `three-avatar-stage.tsx` defaults to the replaceable generic GLTF morph-target adapter. The bundled Cesium Rigged Figure GLB has a skinned skeleton and a source skeletal clip, but **no facial morph targets**. Tests verify that this asset fails closed; the UI reports its missing facial channels rather than animating an unrelated bone or claiming lip-sync.
- `@pixiv/three-vrm@3.6.1` is pinned exactly and `src/lib/digital-human/vrm-runtime.ts` implements VRM 1.0 load/validation, actual morph-bind inventory, expression-manager binding, optional normalized jaw and bone look-at, natural blinking, update and disposal. The dashboard still defaults to the bundled GLB; an explicit `.vrm` URL is required. Unit tests exercise `three-vrm` classes, and the local-only Pixiv test fixture has now been loaded and behavior-checked in Chromium.
- **Temporary test fixture only:** Pixiv `VRM1_Constraint_Twist_Sample.vrm` is served only by the disposable Vite browser test host; it is not in `public/`, an application route, or production distribution. Chromium loaded its VRM 1.0 runtime and verified 54 humanoid mappings, 57 unique face morph names across 399 influence slots, five vowel presets, bilateral/left/right blink, bone look-at, and happy/angry/sad/relaxed/surprised transitions. It has **no jaw bone** and **none of the ten custom consonant/closure visemes**; attempts to animate them fail closed. Do not claim those missing channels work or select this sample as the production character. I reviewed the embedded VRM Public License 1.0 terms from the official `vrm-c/vrm.dev` GitHub source (`static/licenses/1.0/index.html`) and parsed this sample's VRM metadata: `avatarPermission=everyone`, `commercialUsage=corporation`, `allowRedistribution=true`, `modification=allowModificationRedistribution`, `creditNotation=unnecessary`, and `allowAntisocialOrHateUsage=false`; copyright is `(c) 2022 pixiv Inc.`. The license is non-exclusive/worldwide/royalty-free/non-sublicensable and includes no-warranty/liability terms; it does not itself grant third-party, trademark or personal rights. This technical review is not legal approval. The sample is approved for this local test fixture only; that decision does not authorize production acceptance, deployment, or public distribution. It remains a runtime test instrument, not the production character or a complete facial rig.

## Provider configuration

Configure providers in the **server environment/secret manager**, never in browser code. The HTTP adapters are the existing replaceable seam in `src/lib/voice/speech-adapters/http-engine.ts`.

Example non-secret environment settings (replace host/model values with an approved service reachable from the application server):

```dotenv
VOICE_ASR_PROVIDER=openai
VOICE_ASR_BASE_URL=https://speech.internal.example/v1
VOICE_ASR_MODEL=whisper-large-v3
VOICE_ASR_LANGUAGES=bn-BD,en-US
# Add bn-en only when this provider explicitly supports mixed-language input.
VOICE_ASR_TIMEOUT_MS=60000
# Set VOICE_ASR_API_KEY in the server secret manager; do not commit it.

VOICE_TTS_PROVIDER=openai
VOICE_TTS_BASE_URL=https://speech.internal.example/v1
VOICE_TTS_MODEL=approved-tts-model
VOICE_TTS_VOICE=approved-voice-id
VOICE_TTS_LANGUAGES=bn-BD,en-US
# Add bn-en only when this provider explicitly supports mixed-language output.
# Optional alignment metadata: X-ALO-Phoneme-Timings + X-ALO-Audio-Duration-Ms.
VOICE_TTS_TIMEOUT_MS=20000
# Set VOICE_TTS_API_KEY in the server secret manager; do not commit it.
```

Supported adapter values are ASR `openai|none` and TTS `openai|piper|none`; a base URL is required to register an HTTP engine. `VOICE_TTS_PROVIDER` defaults to `none`, and the default TTS language declaration is Bangla only. Explicitly declare `en-US` and especially `bn-en` only after the selected engine claims and is evaluated for those inputs/outputs. Mixed-language text bypasses Bangla-only number rewriting. The ASR/TTS language lists are provider declarations, not proof of quality. Piper does not use an API key unless the deployment adds one in its gateway.

The AI reply must use ALO's existing company AI-provider configuration, routing, budget, data-classification and external-processing policy. Do not add a direct browser API key or bypass that gateway.

**Secret controls:** use the approved secret manager or deployment environment injection; keep secret values out of Git, fixtures, screenshots, URLs, support bundles, shell history, chat and logs. Do not put a secret in `NEXT_PUBLIC_*` settings. Restrict outbound network access to approved provider endpoints. A loopback URL is only reachable from the app's own network namespace; it is not a general remote worker address. The adapters fail closed when unconfigured, unsupported for a declared language, or unreachable. They do not synthesize placeholders or invent transcripts.

## Operations and troubleshooting

1. Confirm the app server has the approved ASR/TTS endpoints, secret references and provider language declarations. From an authenticated tenant, inspect `/api/voice/health`; its `speech.asr` and `speech.tts` values describe configuration/health, not evaluated accuracy.
2. Test short, consented utterances in **Bangla (`bn-BD`)**, **English (`en-US`)**, and **mixed (`bn-en`)** separately. Enable `bn-en` only when the provider explicitly declares it; verify the transcript, existing AI reply, completed non-simulated TTS job, and tenant-owned audio. If the provider supplies aligned timings, verify its audio-clock frames; absent timing must remain an explicit no-sync state. Never copy raw recordings/transcripts into ordinary logs.
3. Let actual audio playback finish to commit `completed`; interruption must stop local playback/capture and commit `cancelled`. Confirm the stored session sequence and failure/event metadata using approved operator tooling.
4. If a browser/app process disappears, reopen the same session. The heartbeat protects a live turn; recovery is rejected until the 90-second lease expires. Once stale, the next open/recovery marks that sequence `recovered`, after which the next sequence can start.
5. Keep ASR raw-audio cleanup and existing voice-storage retention under the platform's storage policy. TTS artifacts remain in the existing company-scoped storage lifecycle; this change does not introduce a new retention or deletion policy.
6. Do not run migrations, change a production database, deploy, or change provider secrets as part of code verification. Staging/production operations require separate approval and valid deployment credentials.

Expected honest failures when providers are absent or fail:

- ASR: HTTP 503 / `SPEECH_PROVIDER_UNAVAILABLE`, with no transcript. The ASR job is recorded as failed and `simulated: false`.
- AI: HTTP 503 / an AI gateway error, with the user turn and failed lifecycle recorded and no agent answer.
- TTS: the existing job is marked failed with no output key; no audio or metering is claimed.
- Session: 404 for a non-owner, 409 for stale sequence/invalid transition/live recovery, and rate limiting for abuse-sensitive operations.

## Measurable release gates

These are release targets, **not current results**. Capture provider IDs, language, anonymized utterance ID, timestamp, latency and reviewer outcome; do not include secret values or raw audio in the release log.

| Gate | Required measurement |
|---|---|
| Real ASR, each language | At least 20 previously unseen utterances per language from at least 5 speakers; publish a separately checked reference. English WER ≤20%; Bangla character error rate ≤20%, with code-switched samples reported separately. 100% of unavailable-provider probes must return an explicit failure with no transcript. |
| Real TTS, each language | At least 20 non-simulated generated samples per language. Five native listeners score intelligibility/naturalness; mean MOS ≥4.0/5 in each language, no missing/truncated audio, and a completed job/output key for every accepted sample. Report p50/p95 synthesis and retrieval latency. |
| End-to-end voice turn | At least 20 real microphone turns per language. Every successful turn must correlate one ASR result, one tenant/company-AI reply, one non-simulated TTS output and one completed durable sequence. For utterances ≤10 seconds, p95 stop-to-playback latency ≤15 seconds; list all provider failures separately. |
| Session correctness and isolation | Ten concurrent starts using the same expected sequence yield exactly one accepted sequence. Stale/duplicate requests do not invoke AI twice. Cancellation stops local capture/playback within 1 second; late replies never commit. Active heartbeat blocks recovery; stale recovery happens only after 90 seconds. Cross-user and cross-tenant reads/starts return 404; a foreign tenant's TTS job cannot complete a turn. |
| Facial animation | Use an approved, rights-reviewed production avatar. Inspect the loaded asset and verify all 15 visemes plus jaw, blink, gaze and emotional-transition channels against `alo-vrm1-full-viseme-v1`; record exact preset/custom expression names and mappings. For phoneme-aligned lip-sync, use real provider timing on the audio clock and require mouth onset within ±100 ms of reference visemes over 20 bilingual clips. Structural unit fixtures and an RMS jaw envelope alone do not pass this gate. |
| Browser/runtime | Current Chromium harness must pass authenticated navigation, real GLB/WebGL rendering, pause/resume/orbit/resize, WebGL cleanup/remount, synthetic-microphone cancellation, no-provider fail-closed behavior, durable session sequencing and tenant checks. Store the JSON evidence and screenshots. Repeat on a supported desktop browser/device. |
| Hardware/deployment | Record exact target CPU/GPU/driver and achieve ≥30 FPS for 30 minutes on the approved production avatar without WebGL context/resource leaks. Run staging acceptance on the approved production database engine before deployment. Do not infer physical-GPU performance from SwiftShader. |

## Current validation record

**2026-12-07 refreshed run:** `npm run typecheck`, `npm run typecheck:tests`, and full `npm run lint` passed using the development Prisma client. `npx vitest run src/__tests__/digital-human src/__tests__/api/chat-digital-human-route.test.ts` passed **12 files / 72 tests**, including three runtime-binding tests. `npm run test:digital-human --prefix tests/browser` passed both isolated runtime and authenticated dashboard suites after `npm ci --prefix tests/browser --ignore-scripts`; `git diff --check` passed after final edits. A ten-category evidence index and release report are in `tool-results/digital-human/`.

- `runtime-browser-evidence.json`, `dashboard-browser-evidence.json`, `dashboard-browser-console.json`, runtime/dashboard screenshots, and app/setup logs are in `tool-results/digital-human/`.
- The browser used an isolated development Next.js server and disposable SQLite database. Chromium 147 exercised the actual default 50,116-byte GLB through WebGL 2 / SwiftShader. This is software-rendering evidence—not target-device, physical GPU, NVIDIA/CUDA, or eGPU validation. The `.vrm` branch was not exercised. The latest isolated run reported 13 FPS / 0.5 ms draw step; the latest authenticated dashboard run reported 20 FPS / 7 ms. These varied headless software-rendering samples are not hardware performance measurements. CPU/GPU utilization, GPU memory, long-session stability, and audio-to-viseme latency were not measured.
- The dashboard microphone is synthetic. The no-provider run produced the expected ASR `503` with no transcript or audio and did not validate real Bangla/English speech, mixed-language quality, provider latency, phoneme timing, or synchronization.
- Fresh default-GLB audit: 22 nodes, one skinned mesh/skin with 19 body joints, one unnamed animation with 57 channels, zero facial morph targets and no named jaw/eye/face/mouth bones. The generic adapter fails closed. New runtime unit tests use real `three-vrm` expression/morph-bind classes to verify binding inventory and mutate a test mesh's morph influence; they do not validate an external asset's visual result. No VRM model is approved or loaded.
- The candidate sample inspected outside the repository is Pixiv's `VRM1_Constraint_Twist_Sample.vrm`: five vowel expressions, 57 facial morph targets and bone look-at, but no jaw or custom consonant visemes for the 15-channel target. Its embedded license URL still needs review and explicit approval before copying it into the repo.
- The sandbox is KVM virtualized with two logical Intel Xeon CPUs and about 3.85 GiB memory, no visible `/dev/dri`, and no `nvidia-smi`/`glxinfo`. No physical target device was available. Environment inspection found no configured `VOICE_ASR_*`/`VOICE_TTS_*` provider variables; no real provider run occurred.
- Typechecking uses the development-only Prisma client generated by `scripts/dev-generate-client.sh`; it does not prove standard pinned-engine generation or production MySQL compatibility. No schema migration, production database change, deployment, or provider-secret update was made.

See `docs/architecture/digital-human-integration-boundaries.md` for renderer/adapter contracts and `docs/reviews/2026-12-03-digital-human-engine-source-audit.md` for the historical asset/runtime audit.
