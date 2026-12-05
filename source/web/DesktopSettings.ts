import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataPath } from '../config/Paths';
import { DEFAULT_CONSENT, parseConsent } from '../privacy/ConsentState';
import type { ConsentState } from '../privacy/ConsentState';
import { COMPANION_MODES } from '../companion/GeneratedCompanionProfile';

export type DesktopSettings = { complete: boolean; consent: ConsentState; companionMode: string };
export class DesktopSettingsStore {
    private queue: Promise<void> = Promise.resolve();
    private value: DesktopSettings = { complete: false, consent: { ...DEFAULT_CONSENT }, companionMode: 'productivity' };
    async load(): Promise<void> {
        try {
            const saved = JSON.parse(await readFile(dataPath('desktop-settings.json'), 'utf8')) as DesktopSettings;
            this.value = this.validate(saved);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                // Corrupt settings fail closed; keep the source for manual recovery.
                console.warn('Privacy settings could not be read. Review setup before enabling features.');
            }
        }
    }
    get(): DesktopSettings { return structuredClone(this.value); }
    private validate(input: Partial<DesktopSettings>): DesktopSettings {
        return { complete: input.complete === true, consent: { ...parseConsent(input.consent), study: false },
            companionMode: COMPANION_MODES.includes(input.companionMode as typeof COMPANION_MODES[number]) ? input.companionMode! : 'productivity' };
    }
    async update(input: Partial<DesktopSettings>): Promise<DesktopSettings> {
        const operation = this.queue.then(async () => {
            const next = this.validate({ ...this.value, ...input });
            const file = dataPath('desktop-settings.json');
            await mkdir(dirname(file), { recursive: true });
            const temporary = `${file}.${randomUUID()}.tmp`;
            try {
                await writeFile(temporary, JSON.stringify(next, null, 2), 'utf8');
                await rename(temporary, file);
                this.value = next;
            } finally { await unlink(temporary).catch(() => undefined); }
        });
        this.queue = operation.catch(() => undefined);
        await operation;
        return this.get();
    }
}
