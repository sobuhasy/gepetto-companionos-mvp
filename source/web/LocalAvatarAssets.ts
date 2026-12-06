import { readFile, realpath, stat, opendir, lstat, open } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';

const MODEL_EXTENSIONS = new Set(['.json', '.png', '.moc3']);
const SDK_EXTENSIONS = new Set(['.js', '.wasm', '.data', '.mem', '.json', '.vert', '.frag', '.glsl']);
const NOTICE_EXTENSIONS = new Set(['.txt', '.md', '.html', '.htm']);
const THUMBNAIL_NAMES = ['icon.png', 'thumbnail.png'];
const THUMBNAIL_MAX_BYTES = 256 * 1024;
const THUMBNAIL_MAX_DIMENSION = 512;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

type LocalModel = { label: string; modelUrl: string; thumbnailUrl?: string };

function contained(root: string, target: string): boolean {
    const path = relative(root, target);
    return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith(`..\\`) && !path.startsWith('../');
}

/** Small, bounded local catalogue; junctions below the authorized root are never followed. */
export async function listLocalModels(root: string): Promise<LocalModel[]> {
    const models: LocalModel[] = [];
    const actualRoot = await realpath(root);
    const thumbnails = new Map<string, string | undefined>();
    let visited = 0;
    let entriesVisited = 0;
    async function thumbnail(parts: string[]): Promise<string | undefined> {
        const key = parts.join('/');
        if (thumbnails.has(key)) return thumbnails.get(key);
        for (const name of THUMBNAIL_NAMES) {
            const path = [...parts, name].map(encodeURIComponent).join('/');
            try {
                await readLocalAvatarThumbnail(actualRoot, path);
                const url = `/models/${path}?thumbnail=1`;
                thumbnails.set(key, url);
                return url;
            } catch { /* Optional, explicitly named thumbnails may be absent or invalid. */ }
        }
        thumbnails.set(key, undefined);
        return undefined;
    }
    async function visit(directory: string, parts: string[], depth: number): Promise<void> {
        if (depth > 6 || visited >= 1000 || models.length >= 200 || entriesVisited >= 10000) return;
        ++visited;
        // Stream large directories; even rejected names count toward the shared budget.
        for await (const entry of await opendir(directory)) {
            ++entriesVisited;
            if (!entry.isSymbolicLink() && !/[\\:%?#\u0000-\u001f]/.test(entry.name)) {
                const target = resolve(directory, entry.name);
                if (contained(actualRoot, await realpath(target))) {
                    const next = [...parts, entry.name];
                    if (entry.isDirectory()) await visit(target, next, depth + 1);
                    else if (entry.isFile() && entry.name.endsWith('.model3.json')) {
                        const model: LocalModel = { label: next.join(' / '), modelUrl: `/models/${next.map(encodeURIComponent).join('/')}` };
                        const thumbnailUrl = await thumbnail(parts);
                        if (thumbnailUrl) model.thumbnailUrl = thumbnailUrl;
                        models.push(model);
                    }
                }
            }
            if (models.length >= 200 || entriesVisited >= 10000) break;
        }
    }
    await visit(actualRoot, [], 0);
    return models;
}

/** Optional catalogue images only: never infer a thumbnail from a rig texture. */
export async function readLocalAvatarThumbnail(root: string, requestPath: string): Promise<{ data: Buffer; extension: string; plainText: boolean }> {
    let decoded: string;
    try { decoded = decodeURIComponent(requestPath); }
    catch { throw new Error('Invalid thumbnail path.'); }
    const parts = decoded.split('/');
    if (!decoded || /[\\:%?#\u0000-\u001f]/.test(decoded)
        || parts.some(part => !part || part === '.' || part === '..')
        || !THUMBNAIL_NAMES.includes(parts.at(-1) || '')) throw new Error('Invalid thumbnail path.');
    const resolvedRoot = await realpath(root);
    let candidate = resolvedRoot;
    for (const part of parts) {
        candidate = resolve(candidate, part);
        if (!contained(resolvedRoot, candidate) || (await lstat(candidate)).isSymbolicLink()) throw new Error('Invalid thumbnail asset.');
    }
    const target = await realpath(candidate);
    if (!contained(resolvedRoot, target)) throw new Error('Invalid thumbnail asset.');
    const handle = await open(target, 'r');
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.size < 33 || info.size > THUMBNAIL_MAX_BYTES) throw new Error('Thumbnail is too large or invalid.');
        // Read at most the limit plus one byte, even if the file grows after stat.
        const buffer = Buffer.alloc(THUMBNAIL_MAX_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        const after = await handle.stat();
        if (length > THUMBNAIL_MAX_BYTES || after.size !== length || after.size !== info.size
            || await realpath(candidate) !== target) throw new Error('Thumbnail changed or exceeds its size limit.');
        const data = buffer.subarray(0, length);
        if (data.length < 33 || !data.subarray(0, 8).equals(PNG_SIGNATURE)
            || data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Thumbnail must be a PNG image.');
        const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
        const depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
        if (!width || !height || width > THUMBNAIL_MAX_DIMENSION || height > THUMBNAIL_MAX_DIMENSION
            || !depths[data[25] ?? -1]?.includes(data[24] ?? -1) || data[26] !== 0 || data[27] !== 0 || (data[28] ?? 2) > 1) {
            throw new Error('Thumbnail PNG dimensions or header are unsupported.');
        }
        return { data: Buffer.from(data), extension: '.png', plainText: false };
    } finally { await handle.close(); }
}

/** Checks lexical paths and real paths, including symlink/junction targets, before reading local assets. */
export async function readLocalAvatarAsset(root: string, requestPath: string, kind: 'model' | 'sdk'): Promise<{ data: Buffer; extension: string; plainText: boolean }> {
    let decoded: string;
    try { decoded = decodeURIComponent(requestPath); }
    catch { throw new Error('Invalid asset path.'); }
    if (!decoded || /[\\:%?#\u0000-\u001f]/.test(decoded)
        || decoded.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('Invalid asset path.');
    }
    const extension = extname(decoded).toLowerCase();
    const plainText = kind === 'sdk' && decoded.startsWith('licenses/') && NOTICE_EXTENSIONS.has(extension);
    if (!plainText && !(kind === 'model' ? MODEL_EXTENSIONS : SDK_EXTENSIONS).has(extension)) throw new Error('Unsupported avatar asset.');
    const resolvedRoot = await realpath(root);
    const candidate = resolve(resolvedRoot, decoded);
    if (!contained(resolvedRoot, candidate)) throw new Error('Asset is outside the configured directory.');
    const target = await realpath(candidate);
    if (!contained(resolvedRoot, target) || !(await stat(target)).isFile()) throw new Error('Invalid avatar asset.');
    return { data: await readFile(target), extension, plainText };
}
