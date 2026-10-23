import { TTS } from './tts_interface';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import { mkdir } from 'node:fs/promises';
import { audioDirectory, resourcePath } from '../config/Paths';

const execFilePromise = promisify(execFile);

export class TtsCoqui implements TTS {
    private readonly outputPath = path.join(audioDirectory(), 'eve_voice_local.wav');
    private readonly speakerPath = resourcePath('reference_audio', 'eve_reference_en.wav');

    public async init(): Promise<void> {
        console.log("Aetherial Vocal Cords (Coqui Local Backup) initialized.");
    }

    public async free(): Promise<void> {
        console.log("Aetherial Vocal Cords (Coqui Local Backup) disconnected.");
    }

    public async generate(text: string): Promise<void> {
        try{
            console.log('[Voice]: Generating optional local backup audio.');
            const useCuda = process.env['COQUI_USE_CUDA'] === 'true';
            await mkdir(path.dirname(this.outputPath), { recursive: true });
            await execFilePromise('tts', ['--model_name', 'tts_models/multilingual/multi-dataset/xtts_v2',
                '--text', text, '--speaker_wav', this.speakerPath, '--language_idx', 'en',
                '--use_cuda', String(useCuda), '--out_path', this.outputPath], { windowsHide: true });
            console.log('[Voice]: Local backup audio is ready for browser playback.');
        } catch {
            throw new Error('Optional local voice failed. Install Coqui and an authorized reference voice, or continue in text-only mode.');
        }
    }
}
