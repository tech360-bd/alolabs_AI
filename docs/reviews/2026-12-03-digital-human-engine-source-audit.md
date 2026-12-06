# ALO Digital Human Engine — source audit and first implementation decision

**Audit date:** 2026-12-03  
**Repository/branch:** `tech360-bd/alolabs_AI`, `arena/fe339399-alolabs-ai`  
**Audited revision:** `2f724b1cd697072366ea77c8588a233380212e0a`, plus the existing uncommitted workspace.  
**Purpose:** Source-level audit for the user's full-body, real-time Bangla/English digital-human specification. The snapshot is recorded because the branch already had 173 modified/untracked status entries before this follow-up runtime work; those files are not treated as part of this implementation.  
**Machine-readable inventory:** [`2026-12-03-digital-human-component-inventory.json`](2026-12-03-digital-human-component-inventory.json)

## Executive result

**Release gate: BLOCKED.** This repository does not currently contain a real-time full-body 3D digital human. It has a useful product/control-plane foundation and a separate 2D presenter prototype, but no bundled VRM/GLB character, no skeletal animation runtime, no body-motion worker, no live avatar event contract, and no verified speech model deployed. The current host has 2 CPU cores, about 3.8 GiB RAM, and no `nvidia-smi`; GPU model inference cannot be honestly tested here.

I inspected current source, not just previous reports. The earlier 21-test report is not used as proof for this audit. Source inspection confirms that:

- `live-scene/` is still a standalone, untracked canvas-2D bust renderer. It is not wired into the authenticated Next.js studio and is not full-body.
- Main app `src/app/api/avatar-voice/*` routes are company-authenticated and defer requests through central media policy. They are not implemented image/TTS engines. The page's consent switch sends a boolean; the durable `VoiceConsent` model/API exists elsewhere, but the avatar page does not record a verified voice/likeness consent artifact.
- `src/lib/voice/speech.ts` has unavailable placeholder engines by default. `speech-bootstrap.ts` can register configured HTTP TTS/ASR adapters, but no deployed model is evidenced by source. `docs/BANGLA_VOICE_MODEL_EVALUATION.md` correctly blocks unapproved Bangla models.
- `src/lib/media-generation/` records/defer jobs through central company policy; it explicitly does not call a video/music model. `InfiniteTalk` and Wan video connectors describe external worker seams; no worker is in the Compose deployment inspected here.
- ALO has an authenticated Socket.IO service and LiveKit connector code. The socket server is a workspace transport, not a digital-human session transport. It has no avatar event channel, media transport, or avatar sequence/cancellation logic. The LiveKit adapter signs tokens and calls the room service; it does not prove a deployed LiveKit SFU.
- `three`, `@react-three/fiber`, and `@types/three` are already in `package.json`, and `src/components/site/hero-3d.tsx` has a decorative R3F Canvas. There is no `.vrm`, `.glb`, `.gltf`, `.fbx`, or `.vrma` asset under `public/`, and no `GLTFLoader`, VRM humanoid, facial-blendshape or motion runtime in application source.
- Existing Prisma models include company-scoped `VoiceLibraryItem`, `VoiceConsent`, `TtsJob`, and `AsrJob`. There is no avatar identity, rig, motion-clip or digital-human session model found in the inspected schema.

## Component reuse matrix

| Component / source path | Classification | Evidence and decision |
|---|---|---|
| Next.js app, company auth, AI router, memory/conversation services | **REUSE** | Existing APIs require company auth; LLM routing and voice conversation services exist. Keep one brain, one tenant boundary and one memory system. |
| `src/lib/voice/speech.ts`, `speech-bootstrap.ts`, `speech-adapters/http-engine.ts` | **EXTEND** | Replaceable TTS/ASR contracts and HTTP adapters exist. Built-in local engines are explicit unavailable placeholders; configuration alone is not proof of successful output. Register approved model adapters here. |
| `src/lib/voice/tts-service.ts`, `asr-service.ts`, `subtitles.ts` | **REUSE / EXTEND** | Real byte/storage/job paths and Bangla normalization/correction infrastructure exist. Extend with streaming chunk/timing contracts only after a real local engine is selected. |
| `src/lib/voice/consent.ts`, `VoiceConsent` schema, `/api/voice/consents` | **REUSE / REPAIR** | Durable consent workflows exist. The avatar page only submits `consent: true`; connect generation/clone capability to verified and revocable consent, not that checkbox. |
| `src/app/api/avatar-voice/*` and `src/components/pages/human-avatar-voice.tsx` | **REPAIR / EXTEND** | Authenticated request wrappers and list UI exist. `generate()` is deferred by policy; the page displays image/audio outputs only and has no 3D character/rig editor. |
| `src/lib/media-generation/` and `/api/media/generate` | **REUSE** | Tenant-scoped job contracts and fail-closed policy exist. They do not synthesize video/music until an approved provider capability is registered. Do not wire raw vendor keys around central policy. |
| `src/lib/integrations/connectors/media/infinite-talk.ts`, `video-gen.ts` | **EXTEND** | Connector boundary for a separately hosted GPU worker exists; current InfiniteTalk adapter has only a connection probe, and video-gen assumes a generic job API. No worker is deployed or tested. |
| `src/lib/realtime/server.ts`, `mini-services/realtime-service/` | **EXTEND** | Authenticated Socket.IO, session revalidation and tenant/user rooms exist. They do not provide WebRTC video/audio or per-avatar sequence/cancel handling. Add digital-human messages only behind an authorized session boundary; never broadcast speech/body commands to the whole company room. |
| `src/lib/integrations/connectors/telephony/livekit.ts` | **REUSE / EXTEND** | LiveKit token/webhook/room-service adapter exists. It is control-plane integration, not the SFU process or an avatar runtime. Verify deployment before advertising live sessions. |
| `live-scene/` | **REUSE as preview / EXTEND** | Real CPU canvas 2D presenter and browser recorder; independent static server, no connection to auth/tenant/AgentOS. Keep as preview/fallback; do not call it a full-body engine. |
| `three`, `@react-three/fiber`, `src/components/site/hero-3d.tsx` | **REUSE as renderer foundation** | Three.js/R3F are installed and used for a decorative hero. No human model loader, VRM runtime, body rig, or character assets exist. |
| Avatar identity + VRM/GLB asset catalogue | **NEW COMPONENT** | No model assets or persistence found. Require asset provenance, per-avatar license and tenant ACL before adding. |
| Versioned avatar event schema, session sequence/cancellation gate | **NEW COMPONENT** | No common speech/face/body/camera event contract found. Implement this first as the safe glue layer. |
| Semantic full-body motion adapter + licensed clip library | **NEW COMPONENT** | No walk/sit/stand/turn/gesture runtime or clip inventory exists. Motion generation, mocap, pose estimation and retargeting must remain distinct adapters. |
| GPU model workers and deployment | **BLOCKED** | No GPU, model weights, avatar worker or production host access in this environment. Do not download weights, rent a GPU or change production. |
| Bangla/English speech models | **BLOCKED pending approval** | Existing model evaluation documents license, provenance, native-speaker and hardware gates. No engine/model output is evidenced as running in the current workspace. |

## Repository research — what actually matches the requirement

The links below were checked through GitHub repository metadata and upstream README/license/tree content. A repository's marketing claim is not runtime evidence. Model weights, assets and datasets have separate terms from the source code.

### The most relevant full-body direction

- [MotionMind](https://github.com/rohitacharyams/MotionMind) is the strongest candidate in the supplied full-body list: its README describes video-to-SMPL motion extraction, retargeting onto VRM, browser scene editing, motion tracks, GLB export and text-to-motion through Kimodo. It displays an MIT code license. **Do not integrate it as the finished ALO runtime yet:** the live text-to-motion endpoint is described as a GPU endpoint (Modal URL), and its live coach uses Gemini Live/Azure. Replace those with an ALO-local worker and AgentOS. Verify the exact Kimodo/model-data terms, bundled avatar redistributability and asset-specific VRM licenses. Importing its entire project would create another studio/AI brain.
- [three-vrm](https://github.com/pixiv/three-vrm) (MIT) is the most direct browser-side VRM loader/runtime candidate; use it with the already installed Three.js/R3F base after adding a properly licensed VRM test character.
- [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache-2.0) can estimate a real user's face, hands and body pose. This is **pose tracking**, not generative motion or semantic animation. It can be an optional camera-driven mocap input.
- [MobilePoser](https://github.com/SPICExLAB/MobilePoser) is full-body pose estimation from mobile IMUs and research datasets. It is not chat-to-motion, and depends on sensor inputs/data; it is not the default human animation engine.
- [MPFB2](https://github.com/makehumancommunity/mpfb2) is an offline Blender/MakeHuman character authoring tool with multiple license notices. It may help create a rigged character but is not a browser runtime; inspect `LICENSE.md`, `LICENSE.CODE.md`, and `LICENSE.ASSETS.md` plus generated asset terms before using output commercially.
- [Kalidokit](https://github.com/yeemachine/kalidokit) is MIT but its README says it is deprecated. It maps MediaPipe landmarks to rig/blendshape values; it does not generate a walk or gesture. Prefer current MediaPipe outputs and a maintained rig adapter unless a pinned Kalidokit version proves necessary.
- [MotionMind](https://github.com/rohitacharyams/MotionMind) alone does not establish that a generated motion model can be redistributed or run on our target GPU; model/clip and server terms remain a gate.

### Real-time digital-human candidates

| Repository | What the source shows | Decision |
|---|---|---|
| [Mynah](https://github.com/honwee/mynah) (Apache-2.0) | Self-hosted WebRTC digital-human orchestration with pluggable avatar workers. README reports a light profile at about 3.5 GB VRAM total, a quality session at about 8–9 GB, and a small session pool at about 17–20 GB on its RTX 4090 test host. Default Edge TTS is not local-only. | **Primary live-worker evaluation**, not automatic integration. Keep ALO AgentOS as brain; replace any cloud TTS with an approved local engine. Revalidate actual weights/licensing and performance on the chosen host. |
| [LiveTalking](https://github.com/lipku/LiveTalking) (Apache-2.0) | WebRTC/RTMP and real-time video transport with selectable audio-driven avatar backends; GPU frame and stream FPS are separate. | Good transport/streaming comparison; source inspection did not establish a VRM skeletal full-body engine. Consider only if its compatible video avatar meets the separate face/video requirement. |
| [PunithVT/ai-avatar-system](https://github.com/PunithVT/ai-avatar-system) (MIT code) | Photo-to-talking-head pipeline with Whisper, Chatterbox and MuseTalk; README claims 2–4 s first video chunk on AWS GPU and downloads roughly 9 GB of MuseTalk models. | **Not full body.** Multi-LLM/cloud options and weight rights need review; not selected over existing ALO control plane. |
| [DuanHangyu/Realtime_human](https://github.com/DuanHangyu/Realtime_human) (repository has a license file) | README describes video-to-face keypoints/3D mesh and WebGL/WASM talking-face rendering with voice services. | A talking-head renderer, not a full skeletal body system. Do not accept it as the required motion engine. |
| [OpenTalking](https://github.com/datascale-ai/opentalking) (Apache-2.0) | Pluggable real-time digital-human orchestration and CPU Light2D preview; GPU engines vary. | Secondary orchestration/reference; its CPU Light2D path is not a realistic full-body human. |

### Face, lip-sync and emotion are separate from body motion

- [NVIDIA Audio2Face-3D-SDK](https://github.com/NVIDIA/Audio2Face-3D-SDK): source README presents Audio2Face + Audio2Emotion, CUDA 12.8+/TensorRT 10.13 and NVIDIA GPU requirements, with 4 GB+ GPU memory recommended. It is **face animation/emotion inference, not full body**. GitHub reports MIT for the SDK source; separately verify downloaded models, runtime redistribution and NVIDIA component terms.
- [MuseTalk](https://github.com/TMElyralab/MuseTalk) (MIT code) animates a face from audio. The README lists Chinese/English/Japanese and reports 30+ FPS on V100, but its own 4 GB RTX 3050 Ti example needs about five minutes for eight seconds of output. **Not a Bangla/full-body pass.**
- [LivePortrait](https://github.com/KlingAIResearch/LivePortrait) has an MIT code license file. It is portrait/head motion and retargeting, not body locomotion; weights and bundled assets still need separate checks.

### Speech and music findings

- Existing ALO evaluation [`BANGLA_VOICE_MODEL_EVALUATION.md`](../BANGLA_VOICE_MODEL_EVALUATION.md) remains the source of truth. It prioritizes **Indic Parler-TTS** and `vits_rasa_13` for Bengali evaluation but requires exact checkpoint rights, native bn-BD review and performance tests; it explicitly holds IndicF5 pending provenance/license resolution.
- [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) source lists 10 languages and does **not** list Bengali. It offers streaming, voice design and emotion/prosody control; use only as an English candidate after model-weight/license validation, not as the Bangla engine.
- [Chatterbox](https://github.com/resemble-ai/chatterbox) source lists 23 languages including Hindi but not Bengali; its README says the repo is archived/no support or updates. It is not a Bangla answer and its checkpoint license must be checked separately.
- [AI4Bharat/Indic-TTS](https://github.com/AI4Bharat/Indic-TTS) has MIT training/evaluation code and lists Bengali among 13 languages, but its README says models are distributed through Bhashini. **Code license does not establish each model/voice license or availability.**
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) is a local inference option; multilingual Whisper includes Bengali, but Bangladeshi speech quality, code-switching, streaming latency and GPU/CPU fit must be measured.
- [YuE2](https://github.com/multimodal-art-projection/YuE) has Apache-2.0 code, but its current README says model weights are CC-BY-NC-4.0; company commercial use requires a separate model license. It also states an NVIDIA GPU with BF16 and 24 GB VRAM for its described pipeline. **Do not use the public weights in the paid product without permission.**

## First implementation in this work package

Added a versioned strict avatar event contract, semantic motion allowlist/state checks, per-session sequence/cancellation gate, and replaceable adapters under `src/lib/digital-human/`. The follow-on `integration-contracts.ts` adds typed renderer/motion/asset-loader ports; strict character manifest checks with byte caps and SHA-256; capability-declared Bangla/English speech streaming and PCM bounds; private worker deployment/readiness contracts; and abort/deadline/error handling. These are interfaces and validators only—there is no concrete renderer, worker, animation asset, model, network client or distributed session service. The sequence gate remains process-local and must be bound to ALO authorization/session lifecycle before network integration.

**Targeted verification on 2026-12-03:** `npx vitest run src/__tests__/digital-human` passed (3 files, 27 tests); `npx eslint src/lib/digital-human src/__tests__/digital-human` passed; and an isolated TypeScript project covering these contracts and tests passed `npx tsc --noEmit` (temporary config removed afterward). Tests cover strict schemas, Bangla/English command payloads, motion compatibility, schema enums, asset metadata/size/digest checks, PCM limits, worker readiness/capacity/GPU limits, adapter timeouts/cancellation/failure mapping, session isolation/order/cancel/close edges. The earlier avatar-event-only suite remains 9/9.

**Prisma/repository typecheck investigation:** Installed CLI and client versions are both Prisma 6.19.2, with engine commit `c2990dca591cba766e3b7ef5d9e8a84796e47ab7`. This workspace's `npm ci --ignore-scripts` skipped Prisma client postinstall; `node_modules/.prisma/client` is absent and `@prisma/client/default.d.ts` points to its missing generated types. `npx prisma generate` requests `schema-engine.gz.sha256` from `binaries.prisma.sh` and fails on the sandbox network boundary; `npx prisma -v` likewise cannot fetch `schema-engine.sha256`. A temporary config used Prisma's bundled WASM schema engine with `--no-engine`, but generation then requested `libquery_engine.so.node.gz.sha256`; temporary config was removed, no DB connection or migration was attempted. Latest `npm run typecheck` fails with 865 TypeScript diagnostics. The errors include missing Prisma declarations/exports and many related `any` errors, and diagnostics in source files such as `src/lib/voice/campaigns.ts`, `src/lib/whatsapp/inbox.ts`, and `mini-services/queue-service/index.ts`. Their root causes are not yet classified and some may cascade from missing Prisma model types. Thus the failure is not attributed solely to Prisma, but these other diagnostics are not declared independent either. No repository-wide typecheck pass is claimed; once generated Prisma declarations are available, remaining errors must be triaged individually. Detailed investigation and next steps are in [`../architecture/digital-human-integration-boundaries.md`](../architecture/digital-human-integration-boundaries.md).

## Hardware and release status

- Current sandbox: 2 CPU cores; about 3.8 GiB RAM; no `nvidia-smi`; no `.vrm/.glb` source assets in `public/`.
- GPU avatar/video/TTS model installs and realistic latency tests are **BLOCKED**. No weights downloaded and no paid resources started.
- Full-body rendering is **NOT STARTED** in the main product. Existing canvas presenter is a 2D fallback only.
- Bangla/English model-backed ASR/TTS are **BLOCKED** until an approved engine and actual model are configured.
- No production deployment, database migration, DNS/Cloudflare/Nginx/PM2 change, secret edit, merge or push was performed.

## External repository inspection record

GitHub API metadata and selected source files were inspected for the candidate repositories named in the user's prompt, including Mynah, LiveTalking, PunithVT AvatarAI, Realtime_human, NVIDIA Audio2Face, MuseTalk, LivePortrait, MotionMind, MobilePoser, MPFB2, three-vrm, Kalidokit, MediaPipe, IndicF5, Indic-TTS, Qwen3-TTS, Chatterbox and YuE. No candidate repository was cloned or added as a dependency. No model weights were downloaded.

## Follow-up: runtime implementation evidence (2026-12-03)

This section supersedes the earlier “no renderer/model” snapshot above where noted. The audit remains historical for items not mentioned here.

- Added `src/components/digital-human/three-avatar-stage.tsx`, mounted in the existing `Avatar & Voice` dashboard panel. It uses Three.js `WebGLRenderer`, `GLTFLoader`, `OrbitControls`, a PBR material path, lighting/shadows, `AnimationMixer`, resize/performance reporting and resource cleanup.
- Bundled `public/models/rigged-figure/RiggedFigure.glb` from Khronos glTF Sample Assets, model attribution Cesium (2017), CC BY 4.0. Upstream Git blob SHA-1: `c505a33dfa5ba84bd5f3dd0a85f74ee4c9978322`; byte size 50,116. The included attribution/license state source and license. This is an engineering sample, not an approved production avatar or likeness.
- The GLB has one skinned mesh/skeleton and one unnamed source animation, and has no facial morph targets. `src/__tests__/digital-human/glb-runtime.test.ts` parses the actual bytes through `GLTFLoader`, checks PBR material / skeleton / absence of face morph targets, and advances a clip via `AnimationMixer`, asserting bone transforms changed. This ran in Vitest/jsdom; it does not prove an actual WebGL browser rendered the stage.
- Added an existing-ALO speech pipeline UI: browser MediaRecorder → authenticated tenant ASR → current ALO company AI chat → current ALO TTS → authenticated tenant audio retrieval. Added `/api/digital-human/asr` with company scope, abuse-sensitive rate limit, `bn-BD`/`en-US` allowlist, bounded supported audio upload, and best-effort deletion of the transient raw-audio object in `finally`. Route tests mock storage and ASR and are only tests of route ownership/cleanup/error behavior.
- The existing HTTP speech adapter supports configured provider endpoints, but the inspected environment had no `VOICE_TTS_*` or `VOICE_ASR_*` provider configuration. There is no real speech transcript, TTS audio, AI turn, or browser microphone execution evidence. No browser binary, NVIDIA/CUDA tooling or GPU was available/configured.
- `npm run typecheck` passes with zero diagnostics after the repository's engine-less development client is generated. The pinned Prisma engine download/generation path remains blocked; do not conflate this typecheck with native/pinned engine verification.
- Current targeted verification at the time of this section: 5 Digital Human test files, 34 tests passed; targeted ESLint passed; `git diff --check` passed. Release stays **BLOCKED** for product-grade face/rig/clip assets, distinct idle/talking/gesture motion, Bangla/English provider execution and quality, viseme lip-sync, durable avatar-session transport, worker/GPU and staging evidence.

## Follow-up: real browser smoke execution (2026-12-03)

The earlier browser-not-run statements above are superseded only for this limited software-rendering smoke test; they remain true for physical GPU, microphone/speech, product-avatar and staging acceptance.

- Added `scripts/verify-digital-human-browser.mjs` and `tests/browser/digital-human/` to launch temporary Vite + headless Chromium against the actual `ThreeAvatarStage` and locally bundled GLB. Browser tooling was provisioned under `/tmp/alo-browser-tools`; no package.json or lockfile changes were made for Playwright/Chromium.
- Execution: **PASS** on Chromium `158.0.8127.0`, using WebGL 2 with SwiftShader software rendering (not a physical GPU). Canvas measured 1180×520; GLB returned HTTP 200 and 50,116 bytes; one clip was loaded; successive rendered frames changed; pause/resume passed; unmount caused the WebGL context to be lost; browser page/console errors were empty. Last observed stage performance readout was 13 FPS, 0.4 ms/frame, 3 draw calls and 514 triangles on this software-rendered run; this number is not target-GPU performance evidence.
- The first browser execution exposed a real React/DOM lifecycle bug: the stage used `host.replaceChildren(canvas)`, detaching a React-managed status node. React then threw `removeChild` and failed to render the stage status. Fixed it to append the renderer canvas without detaching React-owned nodes and explicitly remove that canvas during cleanup. Re-running the browser test passed.
- Verification after the fix: `npx eslint src/components/digital-human/three-avatar-stage.tsx scripts/verify-digital-human-browser.mjs` passed; `npm run typecheck` passed using the development engine-less Prisma client path; `npx vitest run src/__tests__/digital-human` passed (5 files, 34 tests); `git diff --check` passed. The pinned Prisma engine limitation remains unchanged.
- Not covered by the browser harness: microphone permission/capture, real Bangla or English ASR/TTS, AI response, audio-timeline facial animation, interruption against provider jobs, target GPU, native device matrix or staging. Existing service tests continue to mock provider/storage boundaries. Release remains **BLOCKED**.
