# JooVoice episode links: supplemental review

**Review date:** 2026-12-03  
**Scope:** User-provided JooVoice episode description and the repositories named in its excerpt. This supplements the earlier ALO marketing-platform source triage; it does not replace a full review of the original ~60 links.

## JooVoice page

The supplied page is [joovoice.com/andrew](https://joovoice.com/andrew). The page itself was **not fetched**: this environment's outbound network policy only permits GitHub and package-registry hosts. The summary below uses only the episode description and repository links pasted into the request. No JooVoice audio, transcript, source code, or additional claims were inferred.

## Repository dispositions

The supplied video list spans several categories; most projects are developer-agent or UI-design tools, not media generation. Repository names and license identifiers below were checked against GitHub repository metadata on the review date. Metadata checks are not a code, runtime, model-weight, or legal review.

| Repository | Existing in earlier ALO triage? | Relevance to ALO Labs | Disposition |
| --- | --- | --- | --- |
| [Osmantic/ODS](https://github.com/Osmantic/ODS) | No | Private/local AI server that bundles inference, UI, agents, workflows, RAG and image services; possible operator deployment route. | Added to the source inventory as an optional self-hosting reference. Not installed or copied. GitHub reports Apache-2.0; upstream README describes an additional Pixel/ODS-only license exception, so review the exact component terms before any commercial deployment. |
| [a-ghorbani/pocketpal-ai](https://github.com/a-ghorbani/pocketpal-ai) | Yes | Offline/on-device language and speech models; useful mobile/private-AI reference, not a video generator. | Already triaged; no duplicate import or dependency. MIT. |
| [ollama/ollama](https://github.com/ollama/ollama) | No | Local model inference useful for private Bangla/English promotional-script drafting. | Added as an optional loopback-only integration in `live-scene/`; no Ollama runtime or model is bundled. MIT. |
| [backnotprop/plannotator](https://github.com/backnotprop/plannotator) | Yes | Coding-agent plan review; not a marketing-media capability. | Already triaged; no integration. Apache-2.0. |
| [google-labs-code/stitch-skills](https://github.com/google-labs-code/stitch-skills) | No | Agent guidance for Google Stitch design workflows; not a runtime component for this standalone studio. | Added to source inventory, reference only. Apache-2.0; no agent instructions copied. |
| [GoogleChrome/modern-web-guidance-src](https://github.com/GoogleChrome/modern-web-guidance-src) | No | Web-development guidance for coding agents; not an end-user media service. | Added to source inventory, reference only. Apache-2.0; no guidance files vendored. |
| [n8n-io/nod](https://github.com/n8n-io/nod) | No | Personal AI agent/computer-control project; not a video-generation engine. | Added to source inventory, not installed or connected to customer data. Apache-2.0. |
| [alibaba/open-code-review](https://github.com/alibaba/open-code-review) | No | AI code-review tooling; unrelated to marketing content at runtime. | Added to source inventory, engineering reference only. Apache-2.0. |
| [mvanhorn/last30days-skill](https://github.com/mvanhorn/last30days-skill) | Yes | Social/web research skill; could inform future campaign research but is not itself a social-media publisher. | Already triaged; no skill instructions imported or executed. MIT. |
| [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | No | Browser testing/automation tool for developers; not an application dependency. | Added to source inventory, test-tool reference only. Apache-2.0. |
| [tradermonty/claude-trading-skills](https://github.com/tradermonty/claude-trading-skills) | No | Trading-specific workflows unrelated to the marketing platform. | Added to source inventory as out of scope; no files copied or instructions run. MIT. |
| [ag-ui-protocol/ag-ui](https://github.com/ag-ui-protocol/ag-ui) | Yes | Agent/user-interface event protocol; possible future integration for a larger agent console, but unnecessary for this standalone browser studio. | Already triaged; no dependency added. MIT. |
| [meta/astryx](https://github.com/meta/astryx) | Yes | UI/design-system reference. | Already triaged; no dependency added. MIT. |

### What was built from the supplemental list

The relevant missing feature was a privacy-preserving local script-drafting path. `live-scene/` now has an optional Ollama model selector and script-generation action. The static server proxies only two fixed Ollama API routes to a loopback address, validates model names against the installed-model list, limits brief size, and does not expose an arbitrary URL/host parameter to the browser. When Ollama is not installed or running, the studio continues to work and reports that local script generation is unavailable.

This integration does **not** install Ollama, download a model, or imply that the local model is available. To try it separately, install Ollama and pull a model on the same computer, for example `ollama pull qwen2.5:3b`, then restart the studio. The app sends the brief only to the local Ollama endpoint; no cloud fallback is configured. `OLLAMA_BASE_URL`, if set, must be plain HTTP on `localhost`, `127.0.0.1`, or `::1`.

## Limits and follow-up

- No source repository in this episode excerpt is copied into ALO Labs.
- The JooVoice page and episode transcript were not independently verified; only the pasted description was available.
- Repository license metadata is a screening signal, not legal advice. Model weights, extensions, bundled assets and downstream service terms need separate review.
- ODS and the engineering/design agent tools are not running in this workspace. Their runtime, privacy, security and hardware claims have not been tested here.
- Relevant video-human generation, music-generation and Bangla-voice gaps from the broader repository triage remain distinct from local script drafting; Ollama does not provide those capabilities by itself.
