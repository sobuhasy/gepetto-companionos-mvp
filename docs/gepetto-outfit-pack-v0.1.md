# Gepetto Outfit Pack v0.1

Wardrobe Lite is an internal development prototype. It switches complete, compatible exported Live2D model variants through the existing `NativeLive2DRenderer`. It does not modify compiled models, generate clothing geometry, sell assets, implement accounts, process payments or apply DRM.

An outfit must be an independently loadable `.model3.json` export with its referenced `.moc3`, textures and any supported physics/pose assets. An arbitrary PNG or AI-generated fashion illustration cannot be attached automatically to a compiled `.moc3`. A preview PNG is a catalog image, not a wearable asset. The artist or model author must prepare and authorize the exported variants.

## Install a local pack

1. Obtain an official runtime and a base model with two compatible exported costume variants for which you have the necessary rights. Retain the artist's license and attribution documents. Follow [native-live2d.md](native-live2d.md) for the separately obtained runtime; nothing in this pack accepts SDK terms or downloads assets.
2. Put one `outfit-pack.json` at the model directory authorized in **Desktop setup**. Keep the base, variants and preview images beneath that same directory. The prototype reads one pack per authorized model root.
3. Replace the placeholders in [outfit-pack.example.json](examples/outfit-pack.example.json). Its paths are fictional and both licenses deliberately have `verified: false`; it cannot demonstrate model rendering or establish any rights. Use the exact current companion profile ID returned by `/api/companion/presentation` in `companionIds`.
4. In **Appearance & voice**, select the pack's declared base `.model3.json`. The base must match `baseModel.model`. Choose the hanger beside your companion to inspect local outfits, preview one, then equip it. The equipped selection is saved locally without restarting the app.

For example, an authorized model root could contain this private tree. These files are not supplied by the repository:

```text
authorized-models/
  outfit-pack.json
  demo-companion/
    base/base.model3.json
    base/base.moc3
    base/textures/...
    outfits/everyday/everyday.model3.json
    outfits/everyday/everyday.moc3
    outfits/everyday/textures/...
    outfits/evening/evening.model3.json
    outfits/evening/evening.moc3
    outfits/evening/textures/...
    previews/everyday.png
    previews/evening.png
    creator-license-and-notices/...
```

The original base presentation remains the compatibility anchor. Equipping an outfit adds a separate presentation selection; it does not rewrite the base, companion identity, personality, voice, memory, chat or active mode. If Appearance & voice already points directly at a costume export, select the pack's declared base before using its wardrobe. Changing to another companion or base model does not grant compatibility automatically.

Selections are stored in `data/companion/outfits.json` beneath the desktop per-user directory (or the original web data root). The presentation API returns the effective `modelUrl` and the original `baseModelUrl`; Appearance & voice edits the base anchor, so saving a voice does not accidentally replace it with an outfit path. If Cubism cannot decode an equipped export after preflight, the renderer tries the base and keeps the saved outfit metadata for recovery.

## Manifest contract

The machine-readable authoring contract is [outfit-pack.schema.json](examples/outfit-pack.schema.json). Runtime validation also checks actual files and references; passing a JSON schema does not make a model loadable or licensed.

| Field | Meaning |
| --- | --- |
| `format`, `version` | Exact strings `Gepetto Outfit Pack` and `0.1`. |
| `id`, `name` | Stable local pack ID and display name. |
| `baseModel.id` | Stable identifier chosen by the pack author for the compatible base. It is a declaration, not proof of rig compatibility. |
| `baseModel.model` | Root-relative path to the selected base `.model3.json`. |
| `companionIds` | One to 100 exact companion profile IDs permitted to use this pack. No wildcard matching. |
| `variants` | One to 50 exported model variants. The first real demonstration needs two authorized compatible variants. |
| `variants[].id`, `name`, `model` | Unique variant ID, display name and root-relative `.model3.json` path. |
| `variants[].author` | Required artist/author `name`; optional HTTPS `url`. Preserve the attribution required by the actual license. |
| `variants[].license` | Required license `name`, optional HTTPS `url`, exact `usage: "internal-development"`, and boolean `verified`. |
| `variants[].preview` | Optional object containing a root-relative `.png` `image` and descriptive `alt` text. Omit this object when there is no preview; do not use `null`. |

Pack/base/variant IDs contain 1–80 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Names, attribution and license labels have 1–200 characters; companion profile IDs have 1–200 characters and preview alternative text has 1–300 characters. Strings cannot contain control characters. Optional web links use HTTPS and have at most 2,048 characters.

Asset paths have at most 1,024 characters. They use forward slashes and may contain spaces and Unicode filenames. They must be relative to the authorized root, with no leading slash, empty segment, `.` or `..` segment, backslash, colon, percent encoding, query, fragment or control character. Manifest paths are filesystem paths, not `/models/...` URLs. The backend constructs the scoped model URLs itself and checks canonical filesystem containment, including junction/symlink targets. Each model's referenced files must also stay inside the authorized root. Remote models and images are not fetched.

`verified: true` is a local assertion that the person configuring the pack has checked the applicable permissions. It is not a legal certificate, proof of ownership, DRM mechanism or grant from Gepetto, Live2D or the artist. Leave it `false` while rights are unclear; that variant remains disabled for preview/equip. A license name alone is not permission. Retain the actual terms and any evidence of the permitted use beside the private assets, and review redistribution separately.

## Recovery and privacy

A missing/incompatible variant appears unavailable with an explanation. Invalid manifest data leaves the workspace usable with an empty wardrobe notice. Previewing changes only the visible model; canceling restores the equipped/base appearance. Equipping saves the local selection; restarting resolves that selection again against the same authorized root and compatibility checks. Removing or changing assets must recover to an available base appearance with a visible notice, while chat and settings remain available. The acceptance record describes which recovery paths were actually tested.

Outfit selection grants no microphone, camera, screen, memory or cloud consent. Loading stays local, under the authorized model root, through the existing authenticated desktop backend. No character, SDK runtime, preview or license document is downloaded or copied into Git by the wardrobe.

## Rights and the first demonstration

Do not commit Cubism Core/Framework runtime output or third-party `.model3.json`, `.moc3`, textures, physics, poses, expressions, motions, previews or creator documents without explicit redistribution rights. [desktop-windows.md](desktop-windows.md#rights-before-any-redistribution) records the runtime/model categories requiring review. A private development permission may not cover distributing an installer, hosting a model or commercial use.

The locally mentioned Black Wolf Girl and Custom Cat Girl exports are different character exports. Their presence on disk does not establish common base/rig compatibility, authorship, costume rights or redistribution permission. No artist/license evidence was supplied for them, so this change does not register them as verified outfits or include them in the example. The two-outfit visual demonstration remains pending until an authorized compatible pair and its rights metadata are provided. Synthetic automated fixtures are not usable Live2D models.

## Review and acceptance

Review desktop packaging on `codex/windows-desktop` (Phase A commit `95a481c`). Review the wardrobe separately as `codex/windows-desktop...codex/wardrobe-lite`; its branch is based on Phase A. Neither branch is automatically merged or published.

Run `npm test`, `npm run desktop:stage` and `npm run desktop:smoke`. With the separately supplied authorized runtime and two compatible exports, check attribution, preview/cancel, equip, restart persistence, rapid switching, invalid/missing assets and recovery. Confirm the same personality, voice, memory, chat and mode remain active and that browser TTS interruption still owns mouth reset. Record real-asset and clean-machine results in [verification-desktop-wardrobe.md](verification-desktop-wardrobe.md); do not infer those results from a build or synthetic fixture.

`node scripts/smoke-wardrobe.cjs` exercises the Electron UI/backend over three isolated launches using synthetic fixture bytes and a mocked model loader. It is a persistence/control-flow check and does not establish rendering or rights for real assets.
