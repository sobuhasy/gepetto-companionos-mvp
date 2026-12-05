# Desktop and wardrobe verification — 2026-10-23

Phase A is reviewed on branch `codex/windows-desktop`. Phase B uses a separate branch based on the verified Phase A commit. Neither change is merged or published.

## Phase A automated checks

- `npm run build` and `npm test`: passed, **103 tests** including host and runtime regressions; the subsequently added fifth migration policy check also passed (104 tests total).
- Desktop backend integration starts from an unrelated working directory with isolated data, verifies all-resource authentication, invalid tokens, hostile Host/Origin/fetch metadata, readiness, consent intersection and data persistence over shutdown/restart. No live cloud request is made.
- Existing lifecycle, native renderer, browser audio, chat UI, settings navigation, privacy, memory CRUD and SDK-install tests pass. Renderer/audio tests use synthetic/mocked resources and do not prove actual model rendering or audible playback.
- Migration/security helpers cover non-overwriting imports, invalid records and source junction escapes; media permissions fail closed without explicit consent.
- `npm run desktop:pack`: Windows x64 unpacked executable built successfully. Stage inspection confirms no `node_modules`, SDK, models, private audio or credentials.
- `node scripts/smoke-desktop.cjs`: real Electron, two launches with an isolated per-user folder and OS-only PATH (Node/npm absent). Passed sandbox/context isolation/no renderer Node globals, minimal preload, existing canvas mount, authenticated renderer access, unauthenticated 401, first-run capture/cloud defaults, setup via the UI, persisted Study mode/local memory on restart, cloud denial and owned backend termination before each exit. This exercises Electron and the staged application on the development machine, not installation on a clean VM.
- Final `npm run desktop:smoke` also verified encrypted credential ciphertext/retention and live backend acknowledgement, plus a second app launch retaining a single backend. Chromium emitted GPU command-buffer shutdown messages after successful assertions; no real graphics/audio claim is made.
- `npm run desktop:dist`: NSIS installer built successfully, **111,317,588 bytes**, Authenticode **NotSigned**. SHA256: `462D3E0FCC66E2FAA275F50963D7734B563D38DC046673AC8AA6DD321956677D`. Output is ignored under `desktop-artifacts/`, not committed or published.

## Manual checks still required

- A clean Windows 11 VM or physical computer with no separately installed Node/npm: install the unsigned internal setup executable, launch from the Start menu, finish setup, quit, restart, uninstall/reinstall and verify retained per-user data. The development host has Node installed and cannot establish this clean-machine result.
- Authorized official Cubism runtime and licensed exported model: first-run selection, real GPU rendering, runtime replacement recovery, invalid model recovery, Windows microphone permission and actual speaker playback.
- With explicit test cloud consent/credentials: chat against an allowed model, real TypeCast playback, microphone transcription, voice interruption, provider error recovery and persisted memory recall. No new cloud processing is enabled by this work.
- Optional OBS/hardware integrations require their own configured local apps/devices. The native packaged build intentionally omits serial hardware tooling.

## Phase B automated checks

- Branch `codex/wardrobe-lite`, based on Phase A `95a481c`. `npm test` passes **127 tests**; `npm run desktop:stage` builds successfully.
- Eight WardrobeStore tests use two explicitly synthetic model exports to verify temporary preview, separate per-profile persistence, restart, exact companion/base compatibility, attribution/license gating, bounded metadata, local references, missing assets, junction escape rejection, corrupt selection preservation and concurrent updates.
- The HTTP integration verifies preview creates no saved selection, equip overlays only the model, voice edits preserve the declared base, stale profiles/invalid paths fail, restart restores the selection, and a removed texture falls back to the base.
- Thirteen wardrobe UI tests cover preview-before-equip, renderer failure rollback, rapid/stale preview responses, close/cancel restoration, profile/mode changes, close during an equip/clear write, plain-text metadata and local-only thumbnails. A dashboard integration additionally verifies corrupt model/texture decode recovery restores the base and keeps voice/model settings independent.
- Final real Electron `node scripts/smoke-desktop.cjs` passes again on the wardrobe tree, including isolated per-user storage and OS-only PATH.
- Final `node scripts/smoke-wardrobe.cjs` passes **three Electron launches**. It clicks the real hanger/preview/equip/cancel controls against the real authenticated backend using synthetic local files, verifies no preview persistence, equipped restart persistence, invalid-asset restart recovery, unchanged identity/personality/voice/chat/mode/memory/base settings and owned backend shutdown. The model loader is deliberately mocked after bootstrap: **no real Live2D model, texture decoding, GPU rendering or audio is established by this test**. A hidden-window screenshot was stale; it is not evidence of wardrobe visual QA. Chromium again emitted GPU shutdown messages after successful assertions.
- A second unsigned NSIS installer was built with `npm exec -- electron-builder --config electron-builder.cjs --win --x64 --publish never --config.directories.output=desktop-artifacts/wardrobe-lite`. Its SHA256 is `76645824B4697B98E90BA92CD6AD2ED624355C1AA61EB46D9F2FBC7DB840BA10`. It is separate from the Phase A installer and remains ignored/local.

The intended Black Wolf Girl and **Custom Cat Girl** local exports have no supplied artist/license evidence or demonstrated shared base/rig. They were not copied, registered as verified costumes or used for a claimed two-costume visual demonstration. That demonstration, actual rendering/voice/interruption acceptance and clean Windows 11 installer testing remain pending the authorized assets and appropriate test environment.
