# ALO Labs self-hosted marketing media stack — research and integration plan

**Research date:** 2026-12-03  
**Purpose:** Pick compatible, self-hostable tools for a complete marketing-content platform instead of expecting one repository to supply every feature.  
**Research boundary:** GitHub repository metadata, upstream GitHub READMEs/license files where available, and existing ALO Labs engineering/model evaluations. This environment's outbound network is restricted to GitHub and package registries, so non-GitHub product pages/model hubs were not independently fetched in this pass. Existing workspace assessments are linked as such; they are not represented as new upstream verification. No large model, service, or upstream repository was installed.

## Executive recommendation

Build a **composed system with separate replaceable workers**, not a fork of one all-in-one AI repository:

1. Keep ALO Labs' existing Next.js application as the authenticated, multi-tenant control plane: projects, brand kit, prompt/script editor, provider routing, permissions, audit, job lifecycle and user-facing status.
2. Keep the new `live-scene/` browser studio as a CPU-friendly preview/export surface, then migrate its approved UI and renderer into the authenticated product rather than exposing a second production control plane.
3. Reuse the existing local-first Ollama provider, job queue, AI gateway and LiveKit integration. Do not duplicate these with another router or public service.
4. Add isolated model workers behind authenticated internal APIs: a licensed Bangla/English TTS worker; avatar/lip-sync workers; ASR/alignment; and a compositor. Pin code revisions, container digests and model artifact hashes.
5. For live video, evaluate **Mynah** as a starting system and **OpenTalking** as an alternative orchestration framework. For pre-rendered video, evaluate **InfiniteTalk/MultiTalk** and **MuseTalk** separately. Do not assume they share a model, language support, runtime, or licensing scope.
6. Keep music generation out of paid production until model-weight rights are cleared. The current procedural music and properly licensed/commissioned music assets are safer short-term choices.

There is no single source reviewed here that delivers commercial-ready Bangla TTS + consent-safe voice cloning + Bangla lip-sync + expressive video + full music generation + live streaming as one self-hosted install. The actual work is at service boundaries, model governance, adapters and quality testing.

## What already exists in ALO Labs

The broader repository already has more platform foundation than the standalone demo:

- Provider-neutral and local-first AI routing, Ollama configuration, strict local-only routing, and a local inference Compose profile (`src/lib/ai-router/`, `docker-compose.inference.yml`, `docs/AI-SYSTEM-GUIDE.md`). A real Ollama service/model has not been shown running in this workspace.
- AI/media request records, a job queue, speech adapters, Bangla text helpers, and voice governance/consent components (`src/lib/media-generation/`, `src/lib/voice/`). Existing documentation explicitly says model execution and quality remain unverified.
- LiveKit meeting/integration adapters are already present in the control-plane code and architecture notes. That is not evidence of a deployed SFU. LiveKit is transport/session infrastructure, not a lip-sync or video-generation model.
- The repository has a careful Bangla voice model review and deployment gate: [`BANGLA_VOICE_MODEL_EVALUATION.md`](../BANGLA_VOICE_MODEL_EVALUATION.md), [`INFRASTRUCTURE_PLAN.md`](../INFRASTRUCTURE_PLAN.md), and [`IMPLEMENTATION_ROADMAP.md`](../IMPLEMENTATION_ROADMAP.md).
- The new [`live-scene/`](../../live-scene/README.md) is a working CPU-only illustrated 2D prototype with audio-energy mouth animation, sample audio, procedural music and browser recording. Its optional Ollama script helper is a prototype endpoint; the production app should route through the existing authenticated provider gateway instead.

**Important distinction:** the presence of an adapter, route, Compose file or model entry is not proof of an installed model or an end-to-end successful generation. Current host inspection found no `nvidia-smi`, only 2 CPU cores and about 3.8 GiB RAM; this sandbox cannot run or capacity-test the GPU workloads below.

## Component evaluation

### A. Live human/avatar sessions

| Candidate | What it contributes | Constraints / decision |
|---|---|---|
| [Mynah](https://github.com/honwee/mynah) | Self-hosted real-time digital-human stack: Go/WebRTC server, Python avatar workers, admin console and replaceable engines. Its README reports (measured on an RTX 4090 host) about 3.5 GB VRAM for its lightest 256 profile plus ASR, about 8–9 GB for one quality session, and about 17–20 GB for a small multi-session pool. | **Best first live-session evaluation** because it publishes resource and license notes and has an API/session boundary. Its default Edge TTS is not a local-only guarantee; swap in an approved local TTS worker. Treat upstream claims as sizing hypotheses and repeat tests on our images/models. Read its [`LICENSING.md`](https://github.com/honwee/mynah/blob/main/LICENSING.md) and validate every downloaded artifact before a commercial deployment. |
| [OpenTalking](https://github.com/datascale-ai/opentalking) | Apache-2.0 orchestration framework with configurable LLM/STT/TTS and avatar/video engines. Includes a CPU Light2D canvas avatar and integration patterns; offers a path from mock/2D up to GPU-backed models. | **Good alternative/reference**, not itself one universally light model. Upstream lists backends with materially different GPU requirements (e.g. Wav2Lip ≥8 GB, MuseTalk ≥12 GB, larger models multi-GPU). Its mock/Light2D path is not photorealistic human video. Avoid deploying cloud providers enabled in sample configs for a strict private instance. |
| [LiveKit](https://github.com/livekit/livekit) + [Agents JS](https://github.com/livekit/agents-js) | Apache-2.0 WebRTC media transport and agent/session framework. | Use for interactive audio/video rooms, reconnects and media routing. It does **not** synthesize faces, voices, or music. ALO already has LiveKit integration; extend that seam instead of adding a second SFU. |

### B. Pre-rendered human/avatar video and lip sync

| Candidate | What it contributes | Constraints / decision |
|---|---|---|
| [MuseTalk](https://github.com/TMElyralab/MuseTalk) | MIT code; audio-driven face/lip-sync for an input portrait/video. Upstream reports 30+ fps on a Tesla V100 after preparation; its own README also reports an 8-second clip taking about 5 minutes on a 4 GB RTX 3050 Ti laptop. | Strong **English/Chinese/Japanese prototype** for dubbing an authorized source video, not proven Bangla. Its listed audio-language examples do not include Bengali. Test the exact version, weights and consented footage; do not promise real-time on modest GPUs based on the V100 number. |
| [InfiniteTalk](https://github.com/MeiGen-AI/InfiniteTalk) | Apache-2.0 repository/model declaration; Wan-based long-duration audio-driven image/video generation, 480p/720p workflows, low-VRAM and multi-GPU modes. | Good offline research candidate for long talking-head scenes. The README uses `chinese-wav2vec2-base`; that is a warning that Bangla audio support is **not established**. Validate Bengali audio encoder, identity stability, duration, and actual memory before adopting. |
| [MultiTalk](https://github.com/MeiGen-AI/MultiTalk) | Apache-2.0 repo/model declaration; prompt-driven multi-person video conversations; 480p single-GPU path and multi-GPU paths documented. | Best fit of these three for scripted multi-character scenes, but the sample pipeline also uses a Chinese wav2vec2 audio encoder; Bangla quality is unproven. 720p/multi-GPU guidance differs by version. Benchmark the exact pinned commit. |
| [Wan2.1](https://github.com/Wan-Video/Wan2.1) | Apache-2.0 model/repository license declaration; general text/image-to-video, useful for backgrounds and B-roll. | The upstream README reports the 1.3B T2V model at about 8.19 GB VRAM and about four minutes for a five-second 480p clip on an RTX 4090, before optional optimizations. This is offline generation, not a live presenter. Keep it as a background/B-roll worker, separate from lip sync. |
| Classic [Wav2Lip](https://github.com/Rudrabha/Wav2Lip) | Well-known lip-sync research baseline. | **Do not use its classic pretrained model in a commercial service** without separate permission; the non-commercial checkpoint restriction is widely known and Mynah has removed classic Wav2Lip from its default stack. Prefer a clearly licensed alternative or a self-trained/authorized checkpoint. |

### C. Bangla and English speech

| Candidate | What it contributes | Constraints / decision |
|---|---|---|
| AI4Bharat [Indic Parler-TTS](https://huggingface.co/ai4bharat/indic-parler-tts) | Existing ALO voice evaluation records Bengali (`bn`), English (`en`) and Hindi metadata and an Apache-2.0 model-card declaration. Prompt-guided voice style offers expressive delivery. | **Priority Bangla/English evaluation**, not auto-approved. Before use, re-check the exact model-card revision, dependencies, speaker/data rights and artifact hash; then native-speaker test bn-BD pronunciation, code-switching, emotions, latency and output quality. Existing detailed evidence/decision is in `docs/BANGLA_VOICE_MODEL_EVALUATION.md`. |
| AI4Bharat [vits_rasa_13](https://huggingface.co/ai4bharat/vits_rasa_13) | Smaller preset-voice comparison candidate with Bengali coverage recorded in the existing evaluation. | Card was recorded there as CC-BY-4.0; attribution and underlying speaker/data rights need review. Compare it with Indic Parler for a lower-resource worker. |
| [IndicF5](https://github.com/AI4Bharat/IndicF5) | Upstream README explicitly lists Bengali among 11 languages and takes text + reference audio + reference transcript. Potential reference-voice/prosody route. | GitHub reports no SPDX license and the root tree has no LICENSE in this check. Existing model review also flags unresolved checkpoint/data provenance. **HOLD for commercial use** until the exact checkpoint and rights are cleared in writing. |
| [CosyVoice](https://github.com/QwenAudio/CosyVoice) | Apache-2.0 code; multilingual generation and emotion/instruction controls. | Current README lists Chinese, English, Japanese, Korean, German, Spanish, French, Italian and Russian, not Bengali. Good English and expressive-voice option; do not label it Bangla-capable without a separate checkpoint/test. Weight terms must still be checked. |
| [OpenVoice](https://github.com/myshell-ai/OpenVoice) | MIT code and explicit commercial-use statement for V1/V2; voice tone-color conversion/cloning toolkit. | Not evidence of native Bangla text pronunciation by itself. Use as an optional voice-conversion stage only after a Bangla-capable base TTS and explicit speaker consent. |
| [F5-TTS](https://github.com/SWivid/F5-TTS) | MIT code and strong voice-cloning research pipeline. | Upstream says pretrained weights are CC-BY-NC due to training data. **Not for commercial product with those weights.** A separate, rights-cleared trained checkpoint would require a new review. |
| [MMS Bengali](https://huggingface.co/facebook/mms-tts-ben) | Bengali-specific speech model. | Existing ALO evaluation records the official model card as CC-BY-NC-4.0. **Exclude from paid SaaS.** |
| [Offline BanglaTTS](https://github.com/shhossain/BanglaTTS) | MIT-licensed small Bangla TTS project. | Last upstream push shown by GitHub was 2023; quality, dependency safety, voice/data license and current Python compatibility were not tested. Keep as a legacy baseline to benchmark, not a production pick. |
| Edge TTS / browser system voices | Quick fallback and currently available voice samples. | External Edge service is not self-hosting; system voices vary by device. Do not make either a privacy or quality guarantee. Current studio documents this boundary. |

**Recommendation:** stage approved Indic Parler-TTS and vits_rasa_13 behind one internal TTS adapter and run a blind bn-BD/English evaluation. Keep cloning disabled until model rights and recorded speaker consent are separately verified. The existing ALO Bangla voice evaluation is more detailed and should remain the source of truth for that gate.

### D. Music, sound effects, and composition

- Existing `live-scene/` procedural Web Audio presets run locally and are useful for demos/bed music; they are not a full text-to-music model.
- [AudioCraft/MusicGen](https://github.com/facebookresearch/audiocraft) releases its **code under MIT but its model weights under CC-BY-NC-4.0**. That code/model split makes it unsuitable for the paid product using the published weights unless separate commercial permission is obtained.
- Do not treat a permissive inference-code license as permission for the checkpoint, training dataset, samples, or generated-output use. Keep generated music out of production until an exact checkpoint and terms are approved.
- **Near-term safe path:** user-uploaded tracks, commissioned/owned music, and sound-effects libraries with recorded commercial licenses; mix/duck and transcode locally. Keep a replaceable `MusicProvider` interface so a cleared local model can be tested later.

### E. Transcription, captions, rendering, and live distribution

- Existing ALO docs already shortlist [Whisper](https://github.com/openai/whisper)/[faster-whisper](https://github.com/SYSTRAN/faster-whisper) and AI4Bharat IndicConformer for Bangla ASR. For Bangla, measure WER/CER and code-switching on native data; don't infer support from a generic multilingual label.
- Use generated TTS text/timing where available; ASR-based captions and word alignment should be a separate service. Word-level aligners may not have a Bengali acoustic model; until validated, captions should be editable and disclosed as estimated rather than “exact.”
- Use FFmpeg as an isolated render worker for timeline composition, audio ducking, subtitles, brand overlays, aspect-ratio exports and codec conversion. Pin a reviewed build and determine whether its codecs/build options change LGPL/GPL distribution obligations.
- Use existing LiveKit for real-time WebRTC transport; use an internal worker queue for batch jobs. Keep render/model services private behind the authenticated app/API and store media in tenant-scoped object storage with retention controls.

## Recommended first production target

Ship a **batch-first creator** before promising real-time photorealistic video:

1. User chooses product, language, brand and consented character/voice.
2. ALO's existing local-first AI router drafts/rewrites the script, with human edit/approval.
3. Approved local TTS generates WAV plus timing; output passes loudness, clipping and pronunciation checks.
4. Avatar worker consumes consented reference media + audio. Use MuseTalk only for an English/Chinese/Japanese prototype; use the Wan/InfiniteTalk/MultiTalk family for offline stylized/long or multi-speaker experiments. Bangla goes behind a feature flag until an audio encoder passes native-speaker lip-sync review.
5. Caption/alignment step produces editable subtitle cues.
6. FFmpeg composes voice, licensed music/SFX, captions, background and brand kit; exports 9:16 and 16:9.
7. Preview, approve, record model/version/asset provenance and publish only through an explicitly authorized connector.

For **live interactive video**, make a separate phase: evaluate Mynah/OpenTalking and LiveKit with one GPU worker. Don't block batch exports on that infrastructure.

## Proposed deployment shape

```text
Browser / ALO Next.js
  └─ authenticated project + media API (existing tenant/auth/audit controls)
      ├─ existing AI router → local Ollama (script/creative copy)
      ├─ job queue / Temporal or existing queue → Redis/Postgres control state
      ├─ TTS worker (approved bn/en voices) → WAV + timing
      ├─ ASR/VAD/alignment worker → editable caption cues
      ├─ avatar workers (Mynah/OpenTalking for live; MuseTalk/Wan-family for batch)
      ├─ FFmpeg render worker → MP4/WebM + subtitles
      ├─ LiveKit for interactive sessions, if enabled
      └─ S3-compatible tenant-scoped object storage (e.g. self-hosted MinIO)
```

Every worker needs an internal service identity, bounded request size, per-tenant concurrency quota, idempotency key, cancellation/timeout, progress events, and no public model port. Store model manifests with repository URL, immutable commit, artifact hash, source/weight license, dataset/voice rights, hardware profile, safety settings, and review state.

## Hardware and deployment reality

- **Current sandbox:** 2 CPU cores, roughly 3.8 GiB RAM, no `nvidia-smi`; it can develop UI/API contracts but cannot validate GPU inference or host the target production stack.
- **CPU-only:** control plane, Ollama small models subject to RAM, 2D canvas scene, FFmpeg light transcodes, asset management. Not enough evidence for real-human avatar generation at interactive speed.
- **One 12–24 GB NVIDIA GPU:** plausible first dedicated inference node. Mynah's docs give an 8–9 GB quality session profile on a 12 GB card; 24 GB is a safer first shared worker for larger batch models and concurrency. Do a measured pilot before sizing/quoting.
- **Wan 14B / multi-person 720p / multiple live sessions:** plan for a 24 GB+ GPU or multi-GPU worker and validate exact quantization/offload path. A low-VRAM switch is not proof of acceptable speed.
- Start with a separated CPU control-plane host and a single private GPU worker; do not expose GPU model ports directly to the internet. Add GPU replicas only after measuring real-time factor, first-frame latency, queue wait, VRAM peak and concurrent session failure.

These are candidate tiers, not a production capacity promise. Upstream model speed claims vary by GPU, model revision, resolution, quantization and whether preprocessing is included.

## Phased execution and acceptance gates

### Phase 0 — freeze requirements, model registry, and rights

- Choose the first deliverable: batch promo export, live avatar call, or both. Recommended order: batch first, live second.
- Record accepted output languages, avatar style, resolution, privacy, retention, monthly concurrency and target latency.
- Resolve exact source/checkpoint/voice rights; do not enable any model marked HOLD/NC.
- Create a native-speaker test set with authorized speakers and written voice/likeness consent. Keep train/eval speakers separate.

### Phase 1 — real speech and script

- Route all script generation through existing tenant-aware provider gateway; retain local-only mode and human approval.
- Stand up the selected TTS worker only after model artifact rights clear. Compare at least two Bangla candidates and one English baseline.
- Acceptance: native review for Bangladesh Bangla, names/numbers/loanwords/code-switching, emotion/prosody, clipping/loudness, objective latency and real WAV files. No synthetic “pass” with stubs.

### Phase 2 — batch avatar + renderer

- Run exact pinned MuseTalk and/or InfiniteTalk/MultiTalk builds against consented sample footage. Compare identity consistency, mouth/audio synchronization, expression, artifacts and clip length.
- Separately score Bangla and English; no model output is assumed language-neutral.
- Acceptance: synchronized output, correct audio duration, subtitle review/correction, 9:16 and 16:9 exports, cancellation/retry tests, visible AI-generated label, source/voice provenance.

### Phase 3 — live session and scaling

- Pilot Mynah/OpenTalking over the existing LiveKit boundary, with local TTS and a single worker first.
- Acceptance: mic/camera permissions, barge-in, disconnect/reconnect, stale audio cancellation, session quotas, no unauthorized model download, per-session VRAM/latency and safe human handoff.

### Phase 4 — music, distribution, and operations

- Start with owned/licensed loops and SFX. Add a model only after checkpoint and output rights approval.
- Add publish/schedule connectors separately with explicit consent, account scopes, approval steps and audit log.
- Acceptance: tenant-isolation test, media retention/delete, content moderation, full audit/provenance, backup/restore, worker health and GPU admission control.

## Do not do

- Do not promise photorealistic live humans from the current canvas demo.
- Do not assume MuseTalk, MultiTalk or InfiniteTalk supports Bangla because the interface accepts an audio file.
- Do not ship MusicGen/F5/MMS non-commercial weights in a paid product.
- Do not use IndicF5 or unlicensed weights until the exact rights/provenance question is resolved.
- Do not expose Ollama, LiveKit, model worker or object-storage admin ports publicly.
- Do not clone a real person's face/voice without documented, revocable consent and lawful basis.
- Do not call a service “integrated” until a real model produces a real artifact in an end-to-end test on the intended GPU.

## Source links reviewed

- [Mynah](https://github.com/honwee/mynah), [Mynah licensing](https://github.com/honwee/mynah/blob/main/LICENSING.md), [OpenTalking](https://github.com/datascale-ai/opentalking)
- [MuseTalk](https://github.com/TMElyralab/MuseTalk), [VideoReTalking](https://github.com/OpenTalker/video-retalking), [MultiTalk](https://github.com/MeiGen-AI/MultiTalk), [InfiniteTalk](https://github.com/MeiGen-AI/InfiniteTalk), [Wan2.1](https://github.com/Wan-Video/Wan2.1)
- [CosyVoice](https://github.com/QwenAudio/CosyVoice), [OpenVoice](https://github.com/myshell-ai/OpenVoice), [F5-TTS](https://github.com/SWivid/F5-TTS), [IndicF5](https://github.com/AI4Bharat/IndicF5), [AudioCraft](https://github.com/facebookresearch/audiocraft)
- Existing ALO evidence: [`BANGLA_VOICE_MODEL_EVALUATION.md`](../BANGLA_VOICE_MODEL_EVALUATION.md), [`INFRASTRUCTURE_PLAN.md`](../INFRASTRUCTURE_PLAN.md), [`ECOSYSTEM_CONTROL_PLANE_2026-11-28.md`](../ECOSYSTEM_CONTROL_PLANE_2026-11-28.md), [`IMPLEMENTATION_ROADMAP.md`](../IMPLEMENTATION_ROADMAP.md)
