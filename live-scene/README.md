# ALO Live Scene

A small, self-contained browser studio for making branded Bangla or English presenter scenes. It runs on CPU in a modern browser and has no runtime package dependencies or external API keys.

**This is a working CPU-only 2D prototype, not a generated human-video model.** The four illustrated characters are drawn on canvas; voice-driven mouth movement is based on audio energy. The `window.aloScene.attachHumanStream(stream)` hook is an integration point for a future GPU-backed human-video service, not an implementation of one.

## Run locally

Requires Node.js 20 or newer.

```sh
cd live-scene
npm start
```

Open <http://localhost:4173>. To choose another port, set `PORT=8080 npm start`. The server binds to `0.0.0.0` by default; `GET /healthz` is a health check, and `GET /__size` reports the static asset footprint. You can also serve the folder with another static web server; the size display is optional.

There are no `npm install` steps for runtime. Run the built-in tests with:

```sh
npm test
```

## Features

- Four original canvas characters and five expression presets.
- Brand colour, display name/role, optional logo and custom image backdrop.
- Portrait (9:16) and landscape (16:9) layouts.
- Eight bundled Bangla and English voice-over samples, plus browser device speech and microphone recording.
- Optional local script drafting through [Ollama](https://github.com/ollama/ollama). Install Ollama separately, pull a model (for example `ollama pull qwen2.5:3b`), and restart the app. The helper sends briefs only to a loopback Ollama service, has no cloud fallback, and does not install or download models. If Ollama is unavailable, all other studio features still work. `OLLAMA_BASE_URL` may override the endpoint only with plain HTTP on `localhost`, `127.0.0.1`, or `::1`.
- Audio-energy mouth states for sample and recorded audio. Captions use an estimated word timeline; they are not forced-aligned.
- Three procedural Web Audio music presets with voice ducking. This is synthesized in the browser and is not a general-purpose music-generation model.
- WebM/MP4 recording when supported by the browser, and full-screen live-scene mode for screen sharing or OBS.
- Local settings saved in the browser. All included character/backdrop assets are local; custom uploads stay in the browser.

## Browser notes

- Recording format and support depend on `MediaRecorder` and the browser. Chromium generally exports WebM; other browsers may offer a supported MP4 codec. Check the downloaded file in your target workflow.
- Browser text-to-speech uses voices installed by the operating system/browser. Its mouth animation is approximate, and device speech is not mixed into the exported recording. Use bundled samples or record through the microphone for audio included in a video.
- Microphone capture requires permission and a secure context (HTTPS or localhost).
- The app is designed for current desktop and mobile browsers, but performance and available codecs vary by device.

## Project layout

- `server.mjs` — zero-dependency static server with safe path handling, CSP, ETags, byte ranges, health/size endpoints and a validated optional loopback Ollama proxy.
- `index.html`, `app.css` — accessible, responsive studio UI.
- `js/core.js` — pure audio, caption, emotion and music-sequencer logic.
- `js/avatar.js` — canvas character and scene renderer.
- `js/music.js` — procedural Web Audio instrument and mixer.
- `js/app.js` — UI, voice playback, recording and export orchestration.
- `assets/voice/` — bundled sample voice-overs.
- `assets/backdrops/` — backdrop originals and optimized WebP images.
- `assets/fonts/` — local Inter and Noto Sans Bengali font files and license texts.
- `tests/core.test.mjs`, `tests/server.test.mjs` — Node built-in test-runner tests for scene logic and the local AI proxy.

The supplemental JooVoice episode/repository review is in [`../docs/reviews/2026-12-03-joovoice-ai-tools-review.md`](../docs/reviews/2026-12-03-joovoice-ai-tools-review.md). Third-party attributions and font licensing are in [`NOTICE.md`](NOTICE.md). The surrounding repository has its own license; review that license before redistributing this directory as a standalone package.
