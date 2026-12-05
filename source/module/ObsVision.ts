import OBSWebSocket from 'obs-websocket-js';
import { DEFAULT_CONSENT, requireConsent } from '../privacy/ConsentState';
import type { ConsentState } from '../privacy/ConsentState';

export class ObsVision {
    private readonly obs: OBSWebSocket;
    private readonly sourceName = process.env['OBS_SOURCE_NAME'] ?? 'Display Capture';
    private isConnected = false;
    private connecting: Promise<void> | undefined;

    constructor() {
        this.obs = new OBSWebSocket();
    }

    public async init(): Promise<void> {
        // Desktop connects to OBS only when the user requests a consented capture.
        if (process.env['GEPETTO_DESKTOP'] !== '1') await this.connect();
    }

    private async connect(): Promise<void> {
        if (this.isConnected) return;
        const obsPassword = process.env['OBS_PASSWORD'];
        if (!obsPassword) {
            console.warn('[Vision]: OBS is optional and disabled because OBS_PASSWORD is not configured.');
            return;
        }

        this.connecting ??= (async () => {
            try {
                await this.obs.connect('ws://127.0.0.1:4455', obsPassword);
                this.isConnected = true;
                console.log('[Vision]: Connected to the authorized local OBS session.');
            } catch {
                this.isConnected = false;
                console.warn('[Vision]: Optional OBS connection unavailable. Chat and voice remain available.');
            }
        })();
        try { await this.connecting; }
        finally { this.connecting = undefined; }
    }

    public async captureScreen(consent: ConsentState = DEFAULT_CONSENT): Promise<string | undefined> {
        if (process.env['GEPETTO_DESKTOP'] === '1') {
            requireConsent(consent.screen, 'Screen consent is required.');
            await this.connect();
        }
        if (!this.isConnected) {
            console.warn('[Vision]: Screen capture is unavailable because OBS is not connected.');
            return undefined;
        }

        try {
            const response = await this.obs.call('GetSourceScreenshot', {
                sourceName: this.sourceName,
                imageFormat: 'png',
                imageWidth: 1920,
                imageHeight: 1080,
            });

            console.log('[Vision]: Captured the requested local OBS source.');
            return response.imageData;
        } catch {
            console.warn('[Vision]: Screen capture failed. Check the selected source in OBS and try again.');
            return undefined;
        }
    }

    public async free(): Promise<void> {
        if (!this.isConnected) {
            return;
        }

        try {
            await this.obs.disconnect();
            console.log('[Vision]: Disconnected from OBS.');
        } catch {
            console.warn('[Vision]: Optional OBS session did not disconnect cleanly.');
        } finally {
            this.isConnected = false;
        }
    }
}
