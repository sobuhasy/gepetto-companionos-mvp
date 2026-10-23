import { join, resolve } from 'node:path';

/** Packaged resources are read-only. User files always live outside the install. */
export function resourcePath(...parts: string[]): string {
    return join(resolve(process.env['GEPETTO_RESOURCE_DIR'] || process.cwd()), ...parts);
}
export function dataPath(...parts: string[]): string {
    return join(resolve(process.env['GEPETTO_DATA_DIR'] || process.cwd()), ...parts);
}
export function audioDirectory(): string {
    return process.env['GEPETTO_DESKTOP'] === '1' ? dataPath('audio') : resourcePath('source', 'web', 'public');
}
