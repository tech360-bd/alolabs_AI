# Local-only VRM 1.0 test fixture — NOT a production avatar

This file exists only for local runtime, unit/integration and non-production Chromium validation. It must remain under `tests/browser/fixtures/` and must not be moved into `public/`, imported into an application bundle, registered as a production route, or deployed. The browser harness serves it only from its dedicated local test middleware.

- **Asset:** `VRM1_Constraint_Twist_Sample.vrm` (10,776,032 bytes)
- **Upstream source:** https://github.com/pixiv/three-vrm/blob/dev/packages/three-vrm/examples/models/VRM1_Constraint_Twist_Sample.vrm
- **Upstream Git blob:** `8ee8717df1af676c4ab89c2344d5bcd907d039f9`
- **SHA-256:** `12c2b97e95e700783a6a550dc0eee2d7880aeedccef9ae67bc4c5a2f0f2631a2`
- **Embedded VRM license:** https://vrm.dev/licenses/1.0/
- **Official license source reviewed:** https://github.com/vrm-c/vrm.dev/blob/master/static/licenses/1.0/index.html
- **VRM metadata:** author `pixiv Inc.`, copyright `(c) 2022 pixiv Inc.`, version `v1.0.1`; `avatarPermission=everyone`, `commercialUsage=corporation`, `allowRedistribution=true`, `modification=allowModificationRedistribution`, `creditNotation=unnecessary`, `allowAntisocialOrHateUsage=false`.

The sample is approved for local testing only, not production acceptance or deployment. Its 57 unique face morph target names support five vowel presets (`aa`, `ih`, `ou`, `ee`, `oh`), emotions and blink. It has 54 humanoid mappings and bone-based look-at, but no jaw bone or ten custom consonant/closure visemes needed for the full 15-channel profile. See `tool-results/digital-human/01-selected-asset-and-licensing.md` and related evidence for limitations.

The upstream VRM Public License 1.0 includes conditions and warranty/liability terms. This notice does not replace legal review. Do not use this fixture to imply user likeness consent, product rights clearance, production-readiness, or full viseme support.
