# Gepetto CompanionOS MVP

Gepetto is a privacy-first, avatar-based companion workspace for study, work, creativity, and everyday tasks. One local companion identity carries across modes, voice, and appearance. The direction is **Signal -> Face -> Vessel**: a useful workspace first, richer avatar customization next, and possible robotics embodiment later.

**Status:** single-user internal alpha; source development only. Target milestone: **Signal v0.1, 8 December 2026**. There is no public installer release or authenticated mobile/remote service.

- **Implemented in source:** Windows desktop host and local browser workspace; local identity/settings, tasks, consent-gated memory CRUD, and robotics study; optional OpenAI chat/transcription and TypeCast voice; native Live2D rendering and Wardrobe Lite when supplied with authorized compatible assets.
- **Manual acceptance pending:** current desktop rendering with a real model, actual audible voice/microphone/interruption, two-outfit visual acceptance, and clean-machine Windows installation. Missing-avatar fallback is a usable workspace, not a successful model render.
- **Roadmap:** reusable modular avatars and future Vessel research. No fully offline LLM, generated rigged models, marketplace, payments, or humanoid functionality is implemented.

The owner-reported prior local baseline is **152 tests passed and two desktop smoke phases passed on 5 December 2026**. This README refresh does not rerun or independently establish that result. Linked implementation records contain earlier test counts, dates, and branch status; treat those as historical evidence, not current acceptance.

## Prerequisites

For source builds, use **Windows x64**, Git, and compatible Node.js/npm. Neither `package.json` nor the lockfile root enforces an `engines` or `packageManager` version. Previously tested **Node v24.14.0 / npm 11.18.0** is a reference toolchain, not a declared minimum. Use the committed lockfile with `npm ci`; do not arbitrarily upgrade npm or run `npm audit fix --force`.

Optional features require your own OpenAI/TypeCast accounts, an authorized official **Cubism SDK for Web**, and an authorized compatible exported Live2D model. Native rendering requires neither VTube Studio nor a physical Raspberry Pi Pico.

Installed internal desktop builds carry Electron's runtime, so their destination machine does not need Node.js, npm, or Git. External installer distribution remains blocked; this README documents source onboarding. See [desktop architecture and packaging](docs/desktop-windows.md) and [release limits](#release-limits-and-contribution).

## Quick start: Windows desktop from source

Run each command separately in **Windows PowerShell**, from a directory where you keep projects. Check each result and stop on failure. An existing checkout does not need another clone: open its directory and begin with `npm ci`.

```powershell
git clone https://github.com/sobuhasy/gepetto-companionos-mvp.git
```

```powershell
cd gepetto-companionos-mvp
```

```powershell
npm ci
```

```powershell
npm test
```

```powershell
npm run desktop:start
```

`desktop:start` runs `desktop:stage`, which builds TypeScript and creates the ignored `.desktop-stage/` before opening Electron. It does not create an installer. Automated tests require no proprietary SDK, models, real provider credentials, or paid calls.

On first launch, complete **Desktop setup**; reopen it through **Desktop setup · Internal build**. Keys and avatar assets are optional. Without them, identity/settings, local tasks, consent-gated local memory, and **Robotics study** remain available. Cloud conversation, transcription, and synthesis need their respective credentials and consent. The avatar area explains missing SDK/model setup while the workspace stays usable.

Robotics study provides two fixed local numeric exercises: rotation matrices and planar forward/inverse kinematics, with scoring and worked steps. **Review & create task** asks approval and verifies the saved task. Review dates are suggestions in task details, not scheduled reminders. See [study workflow and limits](docs/robotics-study-session.md).

## Browser developer alternative

After `npm ci`, run these separately from the checkout:

```powershell
npm run build
```

```powershell
npm run start:web
```

Open the printed `http://localhost:<port>` URL. The preferred port is 3000; the server tries the next ten ports when occupied. To choose another preferred port, stop the server, then run separately:

```powershell
$env:PORT = '3001'
```

```powershell
npm run start:web
```

Developer web mode binds to `127.0.0.1` and checks loopback Host, same-origin Origin, and Fetch Metadata. It has **no authentication** and is not a public or remote server. Never expose it to the Internet or bypass its checks. A responsive layout does not provide a mobile remote service.

Desktop uses its own authenticated loopback backend on an OS-assigned port, with sandboxed/context-isolated renderer and no renderer Node access. Its separate per-user data directory is normally `%APPDATA%\Gepetto CompanionOS Internal Development`; web development uses checkout-local data. Keys, privacy settings, and files do not automatically migrate between them. **Bring existing CompanionOS data** offers a checked, non-overwriting import of supported data files; review [migration details](docs/desktop-windows.md#user-files-and-migration) first.

Optional CLI: after `npm run build`, run `npm run start:cli`. It asks permission for session cloud chat/voice and exits if declined. Keyboard chat needs an OpenAI key; microphone input additionally needs an external `sox` executable on PATH and OpenAI transcription access. Selecting microphone input authorizes that recording; CLI memory/screen remain off. It does not open the browser Live2D canvas. Browser/desktop microphone capture uses Chromium, not SoX.

## Cloud, voice, and consent

In desktop **Desktop setup -> Optional cloud credentials**, save an **OpenAI API key** and/or **TypeCast API key**. The host stores these in `credentials.enc` using Electron `safeStorage` and Windows account encryption; the preload exposes configured flags rather than readable keys. Blank fields retain existing keys. Follow any restart message. This encryption applies to credentials, not all local JSON data.

In **Appearance & voice**, set an authorized **TypeCast voice ID**, then choose **Save model and voice**. Model and voice selections are independent. The stock desktop host uses an environment allowlist: it does not read checkout `.env` or inherit developer provider/model overrides. Desktop currently uses the TypeCast adapter default `ssfm-v30`; voice selection is a profile setting.

For **developer web/CLI mode only**, create an ignored `.env` using [.env.example](.env.example) as a starting point. That example currently omits API-key entries; the source supports the following placeholders. Replace them privately only for features you intend to use; never commit real keys.

```dotenv
OPENAI_API_KEY="your_openai_api_key"
TYPECAST_API_KEY="your_typecast_api_key"
COMPANION_VOICE_ID="your_authorized_typecast_voice_id"
TYPECAST_MODEL="ssfm-v30"
TYPECAST_MAX_CHARS="900"
TYPECAST_EMOTION_TYPE="smart"
COMPANION_VOICE_ENABLED="true"
ENABLE_LOCAL_TTS_FALLBACK="false"
ROBOT_BODY_BACKEND="native"
```

`OPENAI_API_KEY` serves cloud chat/transcription. `TYPECAST_API_KEY`, an account-authorized voice, and a compatible `TYPECAST_MODEL` serve synthesis. `OPENAI_CHAT_MODEL` is an optional web/CLI chat-model override. Restart web/CLI after configuration changes. Provider access and charges belong to your accounts.

In **Privacy & Permissions**, **Local-first mode** blocks cloud chat, transcription, and voice generation. For an explicitly authorized cloud demo, disable it, then opt into each needed input separately: **Microphone consent**, **Camera / uploaded image consent**, **Screen context**, and **Memory enabled**. The image permission covers uploads; there is no live camera capture feature. A saved key, model selection, or wardrobe change is never consent.

**Local study records (this visit)** requires a fresh grant after reload, including desktop. Each study save/deletion and study-to-task action still requires explicit approval. Revocation hides records and blocks subsequent access; it does not delete saved files. Re-enable permission to inspect/delete test records. Memory is explicitly created/edited/deleted; chat does not automatically save memories. Revocation stops recording and clears local previews, but cannot retract data already sent, undo a dispatched write, or erase stored memories.

The source has an optional **Coqui fallback** after failed TypeCast synthesis when `ENABLE_LOCAL_TTS_FALLBACK=true`. It requires separately installed Python/Coqui tooling, the `tts` executable, its model, and authorized reference audio. It remains behind the cloud consent gate, so it is not an independent local-first voice/chat service. Packaged desktop bundles no Python, Coqui, or SoX and does not pass that fallback toggle. **No local LLM is implemented.**

Optional OBS screen capture is available through the developer web configuration (`OBS_PASSWORD`, optional `OBS_SOURCE_NAME`) with screen consent and a configured local OBS source. Stock desktop has no OBS credential setup/pass-through path, and Electron screen capture is denied; screen consent alone cannot enable capture there. Optional integrations must not bypass permissions.

## Install the official native Live2D runtime

1. Obtain and extract the SDK yourself from the [official Cubism SDK for Web download](https://www.live2d.com/en/sdk/download/web/). Keep **Core**, **Framework**, and all required license/notice files together.
2. Read the applicable [Proprietary Software License Agreement](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html), [Open Software License Agreement](https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html), and included notices. Review the current [SDK Release License](https://www.live2d.com/en/sdk/license/), especially **AI/chatbot** and **Expandable Application** requirements, before publishing, distributing, or hosting a product.
3. **Only after your informed acceptance**, from the checkout with dependencies installed, run:

```powershell
npm run setup:live2d -- --sdk "C:/SDKs/CubismSdkForWeb" --accept-sdk-license
```

The flag acknowledges applicable SDK terms for this local setup; it is not a blanket grant of publication, redistribution, or model rights. The script does not download the SDK, accept website agreements, fetch a CDN runtime, or copy sample assets. It rejects incomplete SDKs or missing SDK/Core/Framework license files.

Generated `source/web/public/live2d/` contains the bundled Framework, `live2dcubismcore.min.js`, supplied Core runtime companions (such as WASM/data/memory files), external shaders where required, `licenses/`, and installation hashes. Keep the whole generated directory together. It is ignored by Git and **not included in the default desktop stage/installer**, even after setup. Normal builds/tests do not require it.

See [native setup, parameter mapping, recovery, and historical checks](docs/native-live2d.md). Historical browser checks do not establish current desktop acceptance or rights for another asset.

## Obtain an authorized model

Choose a complete rigged export from one of these routes:

- An existing model you own or are explicitly authorized to use for this purpose.
- [Official Live2D sample models](https://www.live2d.com/en/learn/sample/), subject to their [model terms](https://www.live2d.com/en/learn/sample/model-terms/) and applicable free-material/model-specific terms.
- Ready-made/customizable rigged Live2D exports discovered on [BOOTH](https://booth.pm/en/) or [nizima](https://nizima.com/); see the [nizima purchase guide](https://docs.nizima.com/en/guide/purchase/).
- A custom artwork/rigging commission discovered through [VGen](https://vgen.co/) or nizima, respecting platform rules and the creator's agreed scope.

These are discovery sources, **not blanket license recommendations**. No specific listing is established here as licensed for AI companion use. Before purchase/commission, ask for the complete exported `.model3.json`, `.moc3`, actual referenced textures, optional physics/pose/motions/expressions, and notices. A source PSD and editable Cubism `.cmo3` are separate deliverables if needed.

Confirm permission separately for **local AI companion use**, modification/customization, demo recording, any commercial deployment/redistribution, and AI training/generation. Streaming rights do not automatically authorize AI software use or asset redistribution. Retain the actual terms and creator permission privately. If rights are unclear, do not use/distribute the asset or mark its license verified.

VTube Studio-specific toggles/plugins may not work in the native renderer. A PNG or reference sheet is not a rigged model; VRM/3D is not a supported native format merely because it is a VTuber asset.

## Install a complete authorized model

This tree is fictional; no model is supplied:

```text
data/live2d/models/
  my-companion/
    my-companion.model3.json
    my-companion.moc3
    textures/
      texture_00.png
      texture_01.png
    my-companion.physics3.json      (optional)
    my-companion.pose3.json         (optional)
    motions/                       (optional exported assets)
    expressions/                   (optional exported assets)
    creator-license-and-notices/   (retain required notices)
```

Preserve every relative filename and **all `FileReferences`** from the export; copying one JSON is insufficient. Texture names above are examples: use the actual texture files referenced by your model. The current renderer loads the compiled model, PNG textures, and optional physics/pose; retaining motions/expressions does not mean authored motion/expression playback is implemented.

**Desktop:** open **Choose character** beneath the avatar or **Appearance & voice** in settings. In Appearance Studio, use **Locate prepared runtime…** to select the generated `source/web/public/live2d/` directory, not the extracted SDK root; follow **Restart required** with a normal quit/relaunch. Use **Choose model folder…** to authorize the complete model root, select a character card, then choose **Use this character**. Desktop setup links to the same Studio. Files are linked locally, not uploaded or copied. Internal URLs remain available under **Advanced**. See [Appearance Studio onboarding and recovery](docs/desktop-windows.md#appearance-studio-local-character-selection).

**Browser:** the example model URL is `/models/my-companion/my-companion.model3.json`. Optional web/CLI environment settings are:

```dotenv
LIVE2D_MODELS_DIR="data/live2d/models"
LIVE2D_MODEL_URL="/models/my-companion/my-companion.model3.json"
```

`LIVE2D_MODELS_DIR` can instead point to a trusted local root outside the checkout; saved presentation settings override the `LIVE2D_MODEL_URL` fallback. Desktop selects these roots through its UI. Keep private assets outside the checkout where practical. Inside it, use ignored `data/live2d/`; custom locations need local ignore rules before copying files. Models/references must stay under the authorized asset root: no remote URLs, traversal, or escaping junction/symlink targets.

Use a model export supported by its Cubism Core and keep Core/Framework from the same official SDK. **Custom rig parameter names** accepts semantic mappings such as `{"mouthOpen":"ParamMouthOpenY"}`; head, gaze, blink, brow, breathing, and mouth aliases are documented in [native-live2d.md](docs/native-live2d.md#rigged-activity-and-emotion-controls). Missing parameters are skipped and values clamped. Playback lip sync samples actual browser audio; text-only replies do not establish speaking animation. Complex VTube tracking/choreography is outside this slice.

## Wardrobe Lite

Wardrobe Lite switches **complete compatible exported model variants**, not arbitrary PNG clothing. Use the same declared base, compatible rig, and exact current profile ID returned by `/api/companion/presentation`; an asset's presence does not establish compatibility.

Place one local `outfit-pack.json` at the authorized model root, with the base, variants, optional previews, and notices beneath that root. In **Appearance & voice**, select the pack's declared base first. Open the hanger, choose **Preview**, then **Equip outfit** after successful preview. Close the wardrobe to cancel a preview and restore the equipped/base appearance; **Restore original** clears the outfit. Equipping persists locally in `data/companion/outfits.json` under the active web/desktop data root. Identity, base selection, voice, memory, conversation, and mode remain independent.

Use the [pack guide](docs/gepetto-outfit-pack-v0.1.md), [fictional example](docs/examples/outfit-pack.example.json), and [schema](docs/examples/outfit-pack.schema.json). Keep `license.verified` **false** until actual rights are reviewed; false disables preview/equip. Setting it true is a local assertion, not a license grant or compatibility certificate. The visual demo requires **two authorized compatible variants**. There are no payments, marketplace, or automatic clothes generation.

## Future avatar roadmap — NOT implemented

The proposed baseline is a Gepetto-owned or explicitly licensed reusable **adult anime/kemonomimi character** with a standardized semantic rig interface and modular palettes, hair, ears, tails, outfits, and accessories. Owner-supplied concept directions are:

| Direction | Visual reference archetype |
| --- | --- |
| Eve-inspired | Lavender twin-braid, cat-eared CTO |
| Aelira-inspired | Platinum/mint elf scholar with glasses |
| Rea-inspired | Golden-blonde, green-eyed fox/wolf-like guardian in blue clothing |
| Lyriel-inspired | Black-to-violet, cat-eared cyber-goth music architect |

These are concept directions, not model files or a promise to ship exact private characters. Use original authorized artwork, layered parts, compatible rigs, validated complete exports, asset provenance, and a license manifest. Shared semantic conventions need not mean identical topology for every hairstyle, ear, or tail.

Begin with curated pre-rigged template variations. An unvalidated text/image-to-`.moc3` converter is not implemented. Future AI-assisted artwork, segmentation, or rigging requires authorized inputs, explicit rights, and human QA; no training on or upload of third-party/private models by default. Keep the existing complete-export import fallback. Persist companion ID independently of a generated visual preset: appearance changes never grant consent or replace voice/memory. This documentation change adds no generator code.

## Architecture and security boundaries

The TypeScript/Node.js core retains legacy **Aetherial-Eve** names such as `AetherialApp`; that is architectural history, not a fixed public persona. `LlmProvider` separates orchestration from the sole current implementation, OpenAI. Native `RobotBody` and `AvatarLifecycleController` own idle/listening/thinking/speaking; the mounted canvas and browser media session handle real playback lip sync and interruption. Optional VTube/Pico experiments are separate from the default `native` path; the stock desktop omits serial drivers and active-window tooling.

`X-Companion-Consent` declares per-request permissions. Missing permissions default false; local-first defaults true. Desktop additionally intersects declarations with saved grants and authenticates every resource. Consent headers/approval flags are not multi-user authorization. Local clients can assert them in developer web mode. Keep one process per data directory; JSON/JSONL writes are serialized within a process, not across processes.

Memory retrieval is bounded lexical context, not a vector database or automatic diary. Saved memory is treated as background data, but prompt injection remains a limitation. OBS previews can remain in server session memory; revocation cannot recall provider-bound data. Study actions use a restricted approval router; external tools are denied. Legacy experimental integrations are not evidence of an autonomous system-control product.

Detailed records: [avatar lifecycle](docs/avatar-lifecycle.md), [native renderer](docs/native-live2d.md), [desktop security](docs/desktop-windows.md#security-boundary), and [study architecture](docs/robotics-study-session.md#architecture).

## Validation and troubleshooting

For a separate validation session with dependencies installed, run each command separately and stop on failure:

```powershell
npm test
```

```powershell
npm run desktop:smoke
```

```powershell
npm run desktop:stage
```

```powershell
node scripts/smoke-wardrobe.cjs
```

The smoke scripts use isolated temporary data. Synthetic/mocked fixtures establish control flow, security boundaries, and persistence; they do **not** establish real model/texture/GPU rendering, actual audible voice, asset rights, or clean-machine installation. These commands are onboarding instructions, not a claim they were run for this docs-only change. See the [dated verification record](docs/verification-desktop-wardrobe.md).

With owner authorization, an official compatible SDK, authorized model(s), and test data only, manually check:

1. Load a real model; inspect idle, listening, thinking, and speaking with actual playback. Verify missing/invalid model recovery.
2. Grant microphone permission in the app and Windows, then perform an authorized short transcription/voice test. Interrupt playback; confirm the mouth closes and text remains. Cloud tests need separate approval/credentials and may incur charges.
3. Restart; verify model/voice settings. Preview, close/cancel, equip, and restart two compatible outfits; verify persistence and unchanged identity/voice/memory.
4. Complete Robotics study -> **Review & create task**, approve, and inspect Tasks after restart. Grant fresh visit consent to save/inspect/delete a study result; verify revocation and reload behavior.
5. Create a disposable memory, inspect/edit/delete it, and verify consent revocation blocks later access without silently erasing other records. Do not use personal memory for testing.

No paid provider calls, real asset loading, or model downloads belong to this README-only task. Clean-machine install/uninstall/reinstall acceptance is a separate release check.

| Symptom | Check |
| --- | --- |
| Missing avatar/SDK | Select the complete generated runtime in desktop; verify Core, Framework bundle, companions, shaders, and notices. Re-run setup only with your accepted official SDK. |
| Missing model/textures | Select the correct authorized root and `/models/...model3.json`; preserve all referenced files and relative names. A fallback notice is not a render pass. |
| Unsupported Core/rig | Use compatible export/Core versions from one SDK package; check supported parameters and mapping. Missing rig controls cannot produce that animation. |
| WebGL/GPU failure | Inspect console errors, WebGL support, GPU drivers, and shader completeness. Do not indiscriminately disable GPU security checks or the sandbox. |
| Missing cloud response/voice | Check saved desktop keys or web `.env`, provider access, selected voice, and Local-first. Grant only the required permissions; keep text-only operation if synthesis fails. |
| Microphone denied | Enable Microphone consent and Windows microphone access for the app/browser. CLI additionally needs SoX. |
| TypeCast HTTP 422 | Verify voice/model compatibility and text limits. Web/CLI can lower `TYPECAST_MAX_CHARS` or set `TYPECAST_EMOTION_TYPE="off"` (or empty) to omit the prompt. Source retries one validation failure without the prompt when present; text survives failure. Desktop does not inherit these environment overrides. |
| Port occupied | Open the printed fallback URL, or set `$env:PORT = '3001'` before web startup. Desktop chooses its own port. Do not expose a server publicly to work around a local error. |

## Release limits and contribution

This is **source-only review**. Internal installer artifacts are unsigned; packaging dependency remediation/audit, packaged-runtime security review, licensing review, and clean-machine acceptance remain outstanding. **No external installer distribution until resolved.** Older install-from-developer instructions in linked docs do not lift this restriction.

The [dependency security record dated 5 December 2026](docs/dependency-security-2026-12-05.md) reports a production-only audit with zero findings and a full audit with 12 findings (11 moderate, 1 high). Those are dated observations, not a current guarantee or proof the packaged Electron app is secure. This refresh performs no dependency remediation or new audit.

Keep contributions reviewable and preserve repository/dependency/creator license notices. `package.json` declares ISC for repository code; it does not license Cubism, models, art, voices, or other third-party assets. Never commit `.env`, credentials, private memories, voices/reference audio, models, SDK artifacts, `.desktop-stage/`, `desktop-artifacts/`, `node_modules/`, or `dist/`. Review [.gitignore](.gitignore); custom private paths require local exclusions too.

Historical docs retain earlier branch status, test totals, and optional-integration assumptions. Current source and the limits above govern this onboarding guide. Runtime validation and an optional separate `speechText` response contract/implementation are follow-up engineering tasks; current `spokenText` describes synthesized output and does not establish that future field.
