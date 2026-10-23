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
