# ALO Digital Human Engine — integration boundaries

Status snapshot: 2026-12-03. See the [editable architecture diagram](./digital-human-engine-architecture.svg) and the [source audit](../reviews/2026-12-03-digital-human-engine-source-audit.md).

## Implemented source contracts

| Boundary | Source | Responsibility | What it does not prove |
|---|---|---|---|
| Versioned events and session gate | `src/lib/digital-human/avatar-event.ts` | Strict v1 command/cancel/error parsing, safe session ID, monotonic sequence cursor and cancellation cursor | Durable/distributed session state, auth, tenant authorization, transport, or renderer execution |
| Motion semantics | `src/lib/digital-human/motion-catalog.ts` | Maps allowlisted state/gesture/motion intent to a bounded clip plan; rejects incompatible requests | That clip files exist, a rig can play them, or full-body motion was rendered |
| Speech/face/body/renderer ports | `src/lib/digital-human/adapters.ts` | Typed replacement seams retaining session, sequence and abort context | Any concrete adapter or model is installed |
| Asset validation/loading | `src/lib/digital-human/integration-contracts.ts` | Requires a declared humanoid profile and approved rights references; bounds assets to 250 MiB; verifies actual byte count and SHA-256; defines loader/renderer/runtime ports | Legal correctness of a rights record, tenant authorization, file-format parsing, skeleton quality, safe GPU decoding, or actual asset availability |
| Motion runtime port | `src/lib/digital-human/integration-contracts.ts` | Defines initialization, transition, cancellation and disposal; refuses plans absent from a loaded character's declared clip inventory | Motion generation, retargeting, a VRM/GLB runtime, clips, or successful animation |
| Speech port | `src/lib/digital-human/integration-contracts.ts` | Language capability declaration, correlated speech execution context, bounded PCM chunk shape/rate/channels/timing | A configured Bangla or English TTS model, voice rights, intelligibility, latency or synchronized lip motion |
| Worker deployment/health | `src/lib/digital-human/integration-contracts.ts` | Opaque private endpoint/secret references, pinned image digest, reviewed-artifact reference, concurrency/request/time/VRAM limits, health freshness and readiness checks | A deployed worker, network isolation, secret manager enforcement, GPU presence or worker health unless a concrete trusted client runs it |
| Adapter deadline/error boundary | `src/lib/digital-human/integration-contracts.ts` | Propagates caller cancellation, hard timeout, and stable adapter failure codes | Forced termination of a non-cooperative external process; adapters must honor the supplied signal and deployment layer must enforce process/network limits |

The repository already depended on Three.js; no package or lockfile change was needed. The boundary slice now has a **partial concrete runtime** rather than only ports.

## Implemented runtime slice — partial, release blocked

- `src/components/digital-human/three-avatar-stage.tsx` is mounted in the existing Avatar & Voice dashboard panel. It creates a real Three.js WebGL renderer, loads the local GLB with `GLTFLoader`, applies camera/orbit controls, hemisphere/directional lights, shadows, a PBR material path, and plays the source clips through `AnimationMixer`. Resize handling, performance sampling and unmount resource disposal are implemented. **The browser renderer itself has not been exercised in this host.**
- `public/models/rigged-figure/RiggedFigure.glb` is the Khronos Rigged Figure sample (Cesium, 2017, CC BY 4.0), with the upstream license and attribution packaged alongside it. It is a small engineering demonstrator, not a production-ready likeness. It has a skinned human figure and one unnamed skeletal clip, but zero facial morph targets. It cannot supply the required separate idle/talking/gesture set or lip-sync.
- `src/__tests__/digital-human/glb-runtime.test.ts` uses the actual bundled bytes and Three.js `GLTFLoader`; it verifies a `SkinnedMesh`/skeleton and an `AnimationMixer` update that changes bone transforms. This is real model/runtime execution in Vitest/jsdom, **not** browser/WebGL evidence.
- `src/components/digital-human/live-conversation.tsx` provides actual browser `MediaRecorder` capture and calls existing authenticated ALO ASR, AI chat, TTS and private storage endpoints. `src/app/api/digital-human/asr/route.ts` validates language/type/size, uses the existing company identity, temporarily stores the recording for ALO's ASR job, and best-effort deletes the raw audio in `finally`. `src/lib/voice/speech-adapters/http-engine.ts` already supports configured OpenAI-compatible/Piper endpoints. No provider is configured in this host, so no transcript, generated voice or real AI turn was executed. This flow is bounded upload/request-response, not live streaming; server-side provider job cancellation is not wired.
- Current tests cover the actual bundled model parse/clip update and mocked ASR route ownership/cleanup branches; they do not stand in for real speech inference, browser rendering, tenant staging, or native-speaker evaluation.

## Still absent / not verified

No facial viseme or audio-timeline lip-sync runtime, product-grade facial avatar, separate idle/talking/gesture assets, durable digital-human session entity/channel, speech streaming, configured ASR/TTS/AI deployment, private GPU inference worker, GPU hardware, browser execution, staging deployment, or production changes are evidenced. The ASR/AI/TTS request path reuses existing ALO company auth and policy; it is not a durable avatar-session lifecycle. Release remains **BLOCKED**.

## Resource and security assumptions

- Event schemas reject unknown keys and executable/script-like fields; speech text is capped at 4,000 characters and semantic motion IDs are enums.
- Session IDs and deployment/storage/secret references are opaque identifiers, not URLs. The event gate remains process-local; it must be created only after the existing authenticated user/company session has been authorized and must be bound to that session lifecycle.
- Character bytes are size-limited and cryptographically checked before a loader receives them. A loader still needs tenant ACL enforcement, parser hardening, MIME/container inspection, skeleton/clip validation and safe disposal.
- PCM chunks have bounded sample rate, duration and byte count and must match their declared sample timing. Audio storage/transport and consent policy remain in existing ALO services.
- Worker config limits private endpoint references, pins image digest and policy-review reference, caps request size, timeout, concurrent sessions and GPU VRAM. The actual network transport must reject public addresses, validate TLS/auth, cap response bytes, enforce tenant/session binding, and never log raw speech/audio.
- The deployment contract references secret IDs only; it never accepts secret values or performs deployment. Health results are stale after the configured age and readiness fails closed on worker identity, capacity, or VRAM mismatch.
- Existing durable voice/likeness consent must gate any cloning or identity-specific generation. These new types do not replace that workflow.

## Verification performed

- `npm run typecheck` passed with **0 diagnostics** after generating Prisma types through the repository's existing development-only `scripts/dev-generate-client.sh` (`engineType="client"`, WASM query compiler). This proves the current source typechecks against those client declarations; it does **not** verify pinned native Prisma engine generation or production MySQL runtime compatibility.
- `npx vitest run src/__tests__/digital-human` passed: **5 files, 34 tests**. Two tests parse the actual bundled GLB and advance its real skeletal animation using `AnimationMixer`. Three ASR-route tests exercise tenant scoping, failure handling and transient-audio cleanup with mocked boundaries; these are not live speech results.
- Targeted ESLint passed for the renderer, live conversation component, dashboard integration, ASR route and Digital Human tests. `git diff --check` passed.
- No browser binary or WebGL test environment is installed; no browser rendering, microphone capture or visual output was observed. The automation only parsed/animated the asset in Vitest/jsdom.
- No `VOICE_TTS_*` or `VOICE_ASR_*` provider/base URL is configured in the inspected process. No real Bangla or English ASR/TTS/AI turn ran. No NVIDIA/CUDA device/tool is available/configured.

## Prisma generation and typecheck status

- Prisma CLI/client are pinned at 6.19.2. Standard `npx prisma generate --schema=prisma/schema.prisma` remains **blocked**: the sandbox could not fetch Prisma engine checksums/artifacts from `binaries.prisma.sh`, and no approved internal mirror was found.
- The existing `bash scripts/dev-generate-client.sh` succeeds and enables generated model declarations for local development typechecking, but deliberately creates an engine-less `engineType="client"` client backed by WASM/driver adapters. It is recorded as development-only and does not satisfy the pinned-engine production acceptance gate.
- No schema, migration, production database or credentials were changed. No migration was run.

## Next implementation steps

1. Verify the existing Three.js stage in a real Chromium/WebGL browser; measure FPS/draw calls on declared test hardware and exercise resize, cleanup and failure paths.
2. Select an approved product-grade commercial-use human model with actual facial blendshapes plus separately licensed idle/talking/gesture clips; the current CC BY sample is only a rig demonstrator.
3. Configure exact approved Bangla and English ASR/TTS engines through ALO's existing adapter, then execute native-speaker, code-switch, quality and latency tests. Add true streaming and cancel accepted provider jobs if the selected services support it.
4. Add phoneme/viseme timing and a compatible facial rig; verify mouth motion against real generated speech in both languages. The current model cannot do this because it has no facial morph targets.
5. Add durable authenticated digital-human session lifecycle and private realtime media transport using existing ALO auth/tenant systems; current component only relies on the existing per-request company-authenticated APIs.
6. Implement/deploy a private worker only after approved model/license, actual hardware, network/secret controls and deployment authorization are available. None are present here.
7. Verify pinned Prisma engine generation via an approved engine source, then run full relevant integration/browser/staging gates without production changes.

