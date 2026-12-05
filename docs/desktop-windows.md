# Windows desktop — internal development

This is an unsigned internal prototype pending commercial licensing review. It is not a public release. No automatic updater, public publishing or installer signing is configured.

## For someone installing the app

Open `Gepetto-Internal-Development-1.0.0-x64-Setup.exe` from the developer who supplied this internal build, then open **Gepetto CompanionOS Internal Development** from the Start menu. Node.js, npm, Git and PowerShell are not required on the destination computer. Windows may identify an unsigned installer; a public release must complete signing and licensing review first.

The first screen lets you keep your companion or meet a new one, pick a starting mode, choose local memory and cloud permissions, optionally save cloud credentials, and select your own authorized Live2D folder/model. All capture permissions start off and cloud processing starts blocked. Keys are optional: local tasks, settings, memory (with consent) and the companion canvas remain available without cloud services. Open **Desktop setup** later to change these choices. Personality, modes, voice and model presentation remain independent.

No Live2D runtime or characters are bundled. An authorized developer must prepare the official runtime using [native-live2d.md](native-live2d.md), after personally obtaining the SDK and reviewing/accepting its terms. Select the resulting folder containing `live2dcubismcore.min.js`, `cubism-framework.js`, its runtime companions, shaders and license notices. Select the complete model root; the appearance dropdown lists `.model3.json` exports in that folder. No arbitrary PNG can substitute for a rigged export. Reopen the app when changing an already-loaded Cubism runtime version. Missing runtime/model errors stay in the avatar area while the workspace remains usable.

Cloud chat/transcription need your OpenAI API key and cloud consent. TypeCast voice needs its own key and a voice available to your account. A saved key does not grant consent. An unavailable cloud provider/model or optional service produces a recoverable message. The native desktop build omits Pico serial drivers, active-window monitoring, Python, SoX and Coqui tools. Browser microphone recording uses Electron/Chromium and still needs explicit microphone consent and Windows permission. OBS screen capture remains optional; no Electron screen-capture permission is granted automatically.

## User files and migration

Electron supplies its per-user `userData` directory, normally `%APPDATA%\Gepetto CompanionOS Internal Development`. Persistent files are outside the installation:

- `data/ltm/memories.jsonl`, `data/dashboard/tasks.json`, `data/companion/generated-profile.json`, `data/companion/presentation.json` retain their existing formats.
- `desktop-settings.json` holds consent and starting mode across random-port restarts. Browser port-scoped privacy values are ignored in desktop mode.
- `desktop-host.json` records explicitly authorized local model/runtime roots. Assets stay where you put them.
- `credentials.enc` holds Windows-account-encrypted cloud keys via Electron `safeStorage`. The preload can write keys and read configured/not-configured flags; it cannot retrieve plaintext keys. Encryption failures preserve local data and ask for keys again.
- `audio/` and `tmp/` hold generated playback and temporary transcription files. Audio is served through authenticated local URLs, preserving the existing browser audio and lip-sync owner.

Choose **Bring existing CompanionOS data** in Desktop setup and select your old project folder. The importer copies only the four data files above after schema/path checks, never overwrites a destination file, and leaves the source intact. Its result reports copied and skipped files. Existing destination data wins. Back up both folders before manually reconciling skipped files. Private assets, `.env`, credentials, browser chat/session storage and prior privacy grants are not imported automatically. Authorize the original model root separately and set privacy deliberately. Keeping the original folder provides a rollback; the web prototype still works with its original files.

Normal quit requests backend shutdown, closes connections, releases runtime resources, then terminates the owned utility process after a bounded timeout if needed. A host-PID watcher closes the backend after a host crash. Quit/uninstall retain user data. The desktop singleton lock focuses an existing instance instead of creating another backend. A developer web server on another port can coexist using its separate data directory.

## Reproducible development build

On Windows x64 with a development Node/npm toolchain:

```powershell
npm ci
npm test
npm run desktop:dist
```

Use `npm run desktop:start` for a development window or `npm run desktop:pack` for the unpacked executable. Electron, esbuild and electron-builder versions are pinned; the npm lockfile fixes the dependency graph. Electron-builder produces a per-user NSIS installer under ignored `desktop-artifacts/` with `--publish never`. The installer includes Electron's own Node runtime. Reproducible here means the same locked source/dependency build procedure, not a promise of identical timestamped installer bytes.

`scripts/build-desktop.cjs` creates an allowlisted `.desktop-stage/`: bundled backend, minimal host/preload, workspace HTML/CSS/JS, base prompt, internal-build notice and bundled dependency license notices. It fails on unresolved runtime packages. The installed app has no npm development dependency tree, SDK, model assets, sample voices, credentials, virtualenv or development tools. Keep Electron license notices supplied by electron-builder. Never add `data/`, `.env`, `Live2DModels`, SDK folders or the entire checkout to installer resources.

## Security boundary

The backend binds `127.0.0.1` on an OS-assigned port. Electron waits for private IPC readiness and an authenticated HTTP check before opening the workspace. A fresh random session credential remains in main/backend memory; the dedicated Electron session injects it only on requests from the owned workspace to its exact origin. It is absent from URLs, preload APIs and logs. Every desktop route, asset and audio file requires it. Host/Origin/fetch metadata checks reject DNS rebinding and unintended cross-origin requests; no CORS allowance is emitted.

The renderer has context isolation, sandboxing, no Node integration, no remote navigation, no popups/webviews or arbitrary downloads, a restrictive local CSP (including blob textures/audio), and a small main-frame-checked preload API. Camera/microphone permissions are denied unless persisted user consent grants that type. Desktop screen capture is denied; the existing consented OBS route is separate. API consent intersects persisted grants with the request. External model references and symlink escapes are rejected by the local asset loader. Session authentication is enabled for the desktop host; developer web mode remains localhost-only with origin checks and its existing consent header contract.

## Rights before any redistribution

Local runtime installation is not publication permission. Explicit redistribution rights are needed for Cubism Core (`live2dcubismcore*.js`, WASM/data/memory companions), the bundled official Framework/shaders and required SDK notices under the applicable Live2D agreements/release license. Model `.model3.json`, `.moc3`, textures, physics, pose, motions, expressions, previews and creator notices each follow their model/artist license. Third-party reference voices/audio have separate rights. None are copied into Git or this default installer. Review Live2D's current AI/chatbot/Expandable Application requirements before commercial use; do not infer permission from possession of a model or a VTube Studio installation.

## Acceptance record

See the dated implementation record in [verification-desktop-wardrobe.md](verification-desktop-wardrobe.md). A passing unit/build run does not prove actual WebGL rendering, audible audio or clean Windows installation. Keep the clean-machine and real-asset checks explicit.
