import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataPath } from '../config/Paths';
import { validateLocalModelUrl } from '../companion/CompanionPresentation';
import type { CompanionPresentation } from '../companion/CompanionPresentation';

type Author = { name: string; url?: string };
type License = { name: string; url?: string; usage: 'internal-development'; verified: boolean };
type Preview = { image: string; alt: string };
type Variant = { id: string; name: string; model: string; author: Author; license: License; preview?: Preview };
type Pack = { id: string; name: string; baseModel: { id: string; model: string }; companionIds: string[]; variants: unknown[] };
type Selection = { packId: string; variantId: string; baseModelId: string; baseModelUrl: string };
type Item = { id: string; name: string; modelUrl: string; author: Author; license: License; preview?: Preview; available: boolean; reason?: string };
export type WardrobeCatalog = { packName?: string; baseModelId?: string; equippedId: string | null; currentName: string; items: Item[]; notice?: string };

export class WardrobeValidationError extends Error {}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function fail(message: string): never { throw new WardrobeValidationError(message); }
function label(value: unknown, name: string, max = 200): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) fail(`${name} is missing or invalid.`);
    return value.trim();
}
function id(value: unknown): string { const result = label(value, 'Outfit identifier', 80); if (!ID.test(result)) fail('Outfit identifiers must use letters, numbers, dots, underscores or hyphens.'); return result; }
function attribution(value: unknown): Author {
    if (!record(value)) fail('Artist attribution is required.');
    const result: Author = { name: label(value['name'], 'Artist attribution') };
    if (value['url'] !== undefined) {
        const link = label(value['url'], 'Attribution link', 2048);
        try { const url = new URL(link); if (url.protocol !== 'https:' || url.username || url.password) fail('Attribution links must use HTTPS without credentials.'); }
        catch { fail('Attribution links must use HTTPS without credentials.'); }
        result.url = link;
    }
    return result;
}
function license(value: unknown): License {
    if (!record(value) || value['usage'] !== 'internal-development' || typeof value['verified'] !== 'boolean') fail('License information and an explicit local verification status are required.');
    return { ...attribution(value), usage: 'internal-development', verified: value['verified'] };
}
function localPath(value: unknown, suffix: string): string {
    if (typeof value !== 'string' || value.length > 1024 || !value.endsWith(suffix)
        || /[\\:%?#\u0000-\u001f\u007f]/.test(value)
        || value.split('/').some(part => !part || part === '.' || part === '..')) fail('Outfit assets must use safe relative paths inside the authorized model folder.');
    return value;
}
function modelUrl(path: string): string { return `/models/${path.split('/').map(encodeURIComponent).join('/')}`; }
function canonicalBase(presentation: CompanionPresentation): string {
    try {
        if (!presentation.modelUrl) return '';
        const path = decodeURIComponent(validateLocalModelUrl(presentation.modelUrl).slice('/models/'.length));
        return modelUrl(localPath(path, '.model3.json'));
    } catch { return ''; }
}
function contained(root: string, target: string): boolean {
    const path = relative(root, target);
    return !!path && !isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\');
}
function friendly(error: unknown): string { return error instanceof WardrobeValidationError ? error.message : 'This local outfit could not be read. Check its files and try again.'; }

/** Local export variants only. A pack's verification flag records the owner's
 * rights review; this application does not establish or grant those rights. */
export class WardrobeStore {
    private queue: Promise<void> = Promise.resolve();
    constructor(
        private readonly rootProvider: () => string = () => process.env['LIVE2D_MODELS_DIR'] || dataPath('data', 'live2d', 'models'),
        private readonly selectionPath = dataPath('data', 'companion', 'outfits.json'),
    ) {}

    private async asset(root: string, path: string): Promise<{ path: string; size: number }> {
        const target = resolve(root, path);
        if (!contained(root, target)) fail('An outfit asset is outside the authorized model folder.');
        try {
            const actual = await realpath(target);
            if (!contained(root, actual)) fail('An outfit asset points outside the authorized model folder.');
            const info = await stat(actual);
            if (!info.isFile()) fail('An outfit asset is not a regular file.');
            return { path: actual, size: info.size };
        } catch (error) {
            if (error instanceof WardrobeValidationError) throw error;
            fail('An outfit file is missing or unreadable. Restore its authorized export and try again.');
        }
    }

    private async json(root: string, path: string, limit: number): Promise<unknown> {
        const file = await this.asset(root, path);
        if (file.size > limit) fail('An outfit metadata file is too large.');
        try { return JSON.parse(await readFile(file.path, 'utf8')) as unknown; }
        catch { fail('An outfit metadata file contains invalid JSON.'); }
    }

    private async pack(): Promise<{ pack: Pack; root: string }> {
        let root: string;
        try { root = await realpath(this.rootProvider()); }
        catch { fail('No local outfit pack is installed. Choose an authorized model folder and add outfit-pack.json.'); }
        const input = await this.json(root, 'outfit-pack.json', 256 * 1024);
        if (!record(input) || input['format'] !== 'Gepetto Outfit Pack' || input['version'] !== '0.1'
            || !record(input['baseModel']) || !Array.isArray(input['companionIds']) || !input['companionIds'].length || input['companionIds'].length > 100
            || !Array.isArray(input['variants']) || !input['variants'].length || input['variants'].length > 50) fail('Expected a Gepetto Outfit Pack v0.1 manifest with a base model, companion compatibility and 1–50 variants.');
        const pack: Pack = {
            id: id(input['id']), name: label(input['name'], 'Outfit pack name'),
            baseModel: { id: id(input['baseModel']['id']), model: localPath(input['baseModel']['model'], '.model3.json') },
            companionIds: input['companionIds'].map(value => label(value, 'Compatible companion identifier')),
            variants: input['variants'],
        };
        return { pack, root };
    }

    private variant(pack: Pack, input: unknown): Variant {
        if (!record(input)) fail('This outfit has invalid metadata.');
        const variant: Variant = {
            id: id(input['id']), name: label(input['name'], 'Outfit name'), model: localPath(input['model'], '.model3.json'),
            author: attribution(input['author']), license: license(input['license']),
        };
        if (pack.variants.filter(value => record(value) && value['id'] === variant.id).length !== 1) fail('Outfit identifiers must be unique within a pack.');
        if (input['preview'] !== undefined) {
            if (!record(input['preview'])) fail('The outfit preview metadata is invalid.');
            variant.preview = { image: localPath(input['preview']['image'], '.png'), alt: label(input['preview']['alt'], 'Preview description', 300) };
        }
        return variant;
    }

    private compatibility(pack: Pack, presentation: CompanionPresentation): void {
        if (!pack.companionIds.includes(presentation.profileId)) fail('This outfit pack is not compatible with the selected companion.');
        if (canonicalBase(presentation) !== modelUrl(pack.baseModel.model)) fail('This outfit pack needs its declared base model. Choose that authorized base model in Avatar settings first.');
    }

    private async model(root: string, path: string): Promise<void> {
        const input = await this.json(root, localPath(path, '.model3.json'), 2 * 1024 * 1024);
        if (!record(input) || input['Version'] !== 3 || !record(input['FileReferences'])) fail('An outfit needs an exported Cubism 3+ model with a moc3 and textures.');
        const refs = input['FileReferences'];
        if (!Array.isArray(refs['Textures']) || !refs['Textures'].length || refs['Textures'].length > 64) fail('An outfit needs 1–64 exported PNG textures.');
        const directory = posix.dirname(path);
        const asset = async (value: unknown, suffix: string) => {
            const file = localPath(value, suffix);
            await this.asset(root, directory === '.' ? file : `${directory}/${file}`);
        };
        await asset(refs['Moc'], '.moc3');
        for (const texture of refs['Textures']) await asset(texture, '.png');
        for (const [field, suffix] of [['Physics', '.physics3.json'], ['Pose', '.pose3.json']] as const) {
            if (refs[field] !== undefined) await asset(refs[field], suffix);
        }
    }

    private async checked(pack: Pack, root: string, presentation: CompanionPresentation, variantId: string): Promise<Variant> {
        const matches = pack.variants.filter(value => record(value) && value['id'] === variantId);
        if (matches.length !== 1) fail('The selected outfit is unavailable. Choose another local outfit.');
        const variant = this.variant(pack, matches[0]);
        this.compatibility(pack, presentation);
        if (!variant.license.verified) fail('This outfit is disabled until its attribution and license rights have been verified locally.');
        await this.model(root, pack.baseModel.model);
        await this.model(root, variant.model);
        if (variant.preview) await this.asset(root, variant.preview.image);
        return variant;
    }

    private async selections(): Promise<Record<string, Selection>> {
        try {
            const data = await readFile(this.selectionPath, 'utf8');
            if (data.length > 1024 * 1024) fail('Saved outfit selections are too large. Keep the file for recovery and review it locally.');
            const input: unknown = JSON.parse(data);
            if (!record(input)) fail('Saved outfit selections are invalid. Keep the file for recovery and review it locally.');
            return Object.assign(Object.create(null) as Record<string, Selection>, input);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null) as Record<string, Selection>;
            if (error instanceof WardrobeValidationError) throw error;
            fail('Saved outfit selections could not be read. The original file has been kept for recovery.');
        }
    }

    private selectionMatches(selection: unknown, pack: Pack, presentation: CompanionPresentation): selection is Selection {
        return record(selection) && selection['packId'] === pack.id && selection['baseModelId'] === pack.baseModel.id
            && selection['baseModelUrl'] === canonicalBase(presentation) && typeof selection['variantId'] === 'string';
    }

    async catalog(presentation: CompanionPresentation): Promise<WardrobeCatalog> {
        await this.queue;
        const result: WardrobeCatalog = { equippedId: null, currentName: 'Base model', items: [] };
        try {
            const { pack, root } = await this.pack();
            result.packName = pack.name; result.baseModelId = pack.baseModel.id;
            for (const [index, input] of pack.variants.entries()) {
                let variant: Variant | undefined;
                try { variant = this.variant(pack, input); } catch (error) {
                    result.items.push({ id: `invalid-${index}`, name: record(input) && typeof input['name'] === 'string' ? input['name'].slice(0, 200) : 'Invalid outfit', modelUrl: '', author: { name: 'Attribution unavailable' }, license: { name: 'License unavailable', usage: 'internal-development', verified: false }, available: false, reason: friendly(error) });
                    continue;
                }
                const item: Item = { id: variant.id, name: variant.name, modelUrl: modelUrl(variant.model), author: variant.author, license: variant.license, available: false };
                try {
                    await this.checked(pack, root, presentation, variant.id);
                    item.available = true;
                    if (variant.preview) item.preview = { ...variant.preview, image: modelUrl(variant.preview.image) };
                } catch (error) { item.reason = friendly(error); }
                result.items.push(item);
            }
            const selected = (await this.selections())[presentation.profileId];
            if (selected) {
                if (this.selectionMatches(selected, pack, presentation)) {
                    const item = result.items.find(value => value.id === selected.variantId && value.available);
                    if (item) { result.equippedId = item.id; result.currentName = item.name; }
                    else result.notice = 'The saved outfit is unavailable. Your base model is being used; restore the outfit files or choose another outfit.';
                } else result.notice = 'The saved outfit no longer matches this companion and base model. Your base model is being used.';
            }
        } catch (error) { result.notice = friendly(error); }
        return result;
    }

    async validate(presentation: CompanionPresentation, variantId: string): Promise<CompanionPresentation> {
        const { pack, root } = await this.pack();
        const variant = await this.checked(pack, root, presentation, id(variantId));
        return { ...presentation, modelUrl: modelUrl(variant.model) };
    }

    async equip(presentation: CompanionPresentation, variantId: string | null): Promise<CompanionPresentation> {
        let effective = presentation;
        const operation = this.queue.then(async () => {
            label(presentation.profileId, 'Companion identifier');
            const saved = await this.selections();
            if (variantId === null) delete saved[presentation.profileId];
            else {
                const { pack, root } = await this.pack();
                const variant = await this.checked(pack, root, presentation, id(variantId));
                effective = { ...presentation, modelUrl: modelUrl(variant.model) };
                saved[presentation.profileId] = { packId: pack.id, variantId: variant.id, baseModelId: pack.baseModel.id, baseModelUrl: canonicalBase(presentation) };
            }
            await mkdir(dirname(this.selectionPath), { recursive: true });
            const temporary = `${this.selectionPath}.${randomUUID()}.tmp`;
            try { await writeFile(temporary, `${JSON.stringify(saved, null, 2)}\n`, 'utf8'); await rename(temporary, this.selectionPath); }
            finally { await unlink(temporary).catch(() => undefined); }
        });
        this.queue = operation.catch(() => undefined);
        await operation;
        return effective;
    }

    async resolve(presentation: CompanionPresentation): Promise<CompanionPresentation> {
        await this.queue;
        try {
            const selected = (await this.selections())[presentation.profileId];
            if (!selected) return presentation;
            const { pack, root } = await this.pack();
            if (!this.selectionMatches(selected, pack, presentation)) return presentation;
            const variant = await this.checked(pack, root, presentation, selected.variantId);
            return { ...presentation, modelUrl: modelUrl(variant.model) };
        } catch { return presentation; }
    }
}
