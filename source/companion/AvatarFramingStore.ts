import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { dataPath } from '../config/Paths';
import { validateLocalModelUrl } from './CompanionPresentation';

export type AvatarFramingPrefs = {
    preset: 'conversation' | 'close';
    modelType: 'auto' | 'full-body' | 'bust';
    zoom: number;
    offsetX: number;
    offsetY: number;
};

export const DEFAULT_AVATAR_FRAMING: Readonly<AvatarFramingPrefs> = Object.freeze({
    preset: 'conversation', modelType: 'auto', zoom: 1, offsetX: 0, offsetY: 0,
});

const MAX_BYTES = 256 * 1024;
const MAX_ENTRIES = 512;
const KEY = /^[a-f0-9]{64}$/;
const FIELDS = ['preset', 'modelType', 'zoom', 'offsetX', 'offsetY'];

export class AvatarFramingError extends Error {
    constructor(message: string, public readonly status = 400) { super(message); }
}

function record(input: unknown): input is Record<string, unknown> {
    return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function assetKey(input: unknown): asserts input is string {
    if (typeof input !== 'string' || !KEY.test(input)) throw new AvatarFramingError('A current local model identity is required.');
}

export function validateAvatarFraming(input: unknown): AvatarFramingPrefs {
    if (!record(input) || Object.keys(input).length !== FIELDS.length || Object.keys(input).some(field => !FIELDS.includes(field))
        || typeof input['preset'] !== 'string' || !['conversation', 'close'].includes(input['preset'])
        || typeof input['modelType'] !== 'string' || !['auto', 'full-body', 'bust'].includes(input['modelType'])) throw new AvatarFramingError('Choose valid framing controls without extra fields.');
    const zoom = input['zoom'], offsetX = input['offsetX'], offsetY = input['offsetY'];
    if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom < 0.5 || zoom > 2.5
        || typeof offsetX !== 'number' || !Number.isFinite(offsetX) || Math.abs(offsetX) > 0.75
        || typeof offsetY !== 'number' || !Number.isFinite(offsetY) || Math.abs(offsetY) > 0.75) throw new AvatarFramingError('Framing zoom or offsets exceed their supported ranges.');
    return { preset: input['preset'] as AvatarFramingPrefs['preset'], modelType: input['modelType'] as AvatarFramingPrefs['modelType'], zoom, offsetX, offsetY };
}

/** Hash authorized path identity only; no model contents or absolute paths leave this helper. */
export async function avatarFramingAssetKey(profileId: string, root: string, modelUrl: unknown): Promise<string> {
    if (typeof profileId !== 'string' || !profileId || profileId.length > 200 || /[\u0000-\u001f]/.test(profileId)) throw new AvatarFramingError('The current companion profile is required.');
    let url: string;
    try { url = validateLocalModelUrl(modelUrl); }
    catch { throw new AvatarFramingError('Choose a local exported model before saving framing.'); }
    try {
        const canonicalRoot = await realpath(root);
        if (!(await stat(canonicalRoot)).isDirectory()) throw new Error('Invalid model root.');
        const modelPath = decodeURIComponent(url).slice('/models/'.length);
        const actual = await realpath(resolve(canonicalRoot, ...modelPath.split('/')));
        const contained = relative(canonicalRoot, actual);
        if (!contained || isAbsolute(contained) || contained === '..' || contained.startsWith(`..\\`) || contained.startsWith('../') || !(await stat(actual)).isFile()) throw new Error('Model is outside the authorized root.');
        const normalizedRoot = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot;
        const normalizedModel = process.platform === 'win32' ? modelPath.toLowerCase() : modelPath;
        return createHash('sha256').update(JSON.stringify(['avatar-framing-v1', profileId, normalizedRoot, normalizedModel])).digest('hex');
    } catch { throw new AvatarFramingError('The authorized model folder or selected export is unavailable. Framing was not saved.', 409); }
}

/** Appearance-only sidecar. One serialized writer per server process; no consent or identity data. */
export class AvatarFramingStore {
    private queue: Promise<void> = Promise.resolve();
    constructor(private readonly path = dataPath('data', 'companion', 'avatar-framing.json')) {}

    private async read(): Promise<Record<string, AvatarFramingPrefs>> {
        try {
            if (!(await lstat(this.path)).isFile()) throw new Error('Invalid framing file.');
            const handle = await open(this.path, 'r');
            let content: Buffer;
            try {
                const info = await handle.stat();
                if (!info.isFile() || !info.size || info.size > MAX_BYTES) throw new Error('Framing file exceeds limits.');
                const buffer = Buffer.alloc(info.size + 1);
                let length = 0;
                while (length < buffer.length) {
                    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
                    if (!bytesRead) break;
                    length += bytesRead;
                }
                if (length !== info.size || (await handle.stat()).size !== info.size) throw new Error('Framing file changed.');
                content = buffer.subarray(0, length);
            } finally { await handle.close(); }
            const input: unknown = JSON.parse(content.toString('utf8'));
            if (!record(input) || input['schemaVersion'] !== 1 || Object.keys(input).some(field => !['schemaVersion', 'entries'].includes(field)) || !record(input['entries']) || Object.keys(input['entries']).length > MAX_ENTRIES) throw new Error('Invalid saved framing.');
            const entries: Record<string, AvatarFramingPrefs> = Object.create(null) as Record<string, AvatarFramingPrefs>;
            for (const [key, value] of Object.entries(input['entries'])) { assetKey(key); entries[key] = validateAvatarFraming(value); }
            return entries;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null) as Record<string, AvatarFramingPrefs>;
            throw new AvatarFramingError('Local framing preferences could not be read. The existing file has been kept for recovery.', 503);
        }
    }

    async get(key: string): Promise<AvatarFramingPrefs> {
        assetKey(key);
        await this.queue;
        return { ...((await this.read())[key] ?? DEFAULT_AVATAR_FRAMING) };
    }

    async update(key: string, prefs: unknown, guard: () => Promise<boolean>): Promise<AvatarFramingPrefs> {
        assetKey(key);
        if (typeof guard !== 'function') throw new AvatarFramingError('Current appearance validation is required.');
        const next = prefs === null ? null : validateAvatarFraming(prefs);
        const operation = this.queue.then(async () => {
            const entries = await this.read();
            const check = async () => { if (await guard() !== true) throw new AvatarFramingError('The companion, model or authorized folder changed. Reload framing before saving.', 409); };
            await check();
            if (next === null) delete entries[key]; else entries[key] = next;
            if (Object.keys(entries).length > MAX_ENTRIES) throw new AvatarFramingError('Local framing preferences have reached their storage limit.', 409);
            const content = `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`;
            if (Buffer.byteLength(content) > MAX_BYTES) throw new AvatarFramingError('Local framing preferences have reached their storage limit.', 409);
            await mkdir(dirname(this.path), { recursive: true });
            const temporary = `${this.path}.${randomUUID()}.tmp`;
            try {
                await writeFile(temporary, content, 'utf8');
                // Recheck after asynchronous disk work. Namespace keys keep an
                // old model's preference separate even across an external race.
                await check();
                await rename(temporary, this.path);
            } finally { await unlink(temporary).catch(() => undefined); }
            return { ...(next ?? DEFAULT_AVATAR_FRAMING) };
        });
        this.queue = operation.then(() => undefined, () => undefined);
        return operation;
    }
}
