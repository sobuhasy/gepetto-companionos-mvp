import * as fs from 'fs';
import { OpenAI } from 'openai';
import * as dotenv from 'dotenv';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { dirname } from 'node:path';
import { dataPath } from '../config/Paths';

const execFilePromise = promisify(execFile);
if (process.env['GEPETTO_DESKTOP'] !== '1') dotenv.config();

export class MicWhisper {
    private client: OpenAI | undefined;

    public async listenAndTranscribe(): Promise<string> {
        const apiKey = process.env['OPENAI_API_KEY'];
        if (!apiKey) {
            console.warn('[Speech]: Add an optional OpenAI API key before requesting cloud transcription.');
            return '';
        }
        this.client ??= new OpenAI({ apiKey });
        const fileName = dataPath('tmp', 'sobu_voice.wav');
        const recordDuration = 60;

        console.log(`\n🎤 [System]: Eve's ears are open. Speak to me for ${recordDuration} seconds...`);

        try {
            await fs.promises.mkdir(dirname(fileName), { recursive: true });
            await execFilePromise('sox', ['-t', 'waveaudio', 'default', '-r', '16000', '-c', '1', '-b', '16', fileName,
                'silence', '1', '0.1', '3%', '1', '2.0', '3%', 'trim', '0', String(recordDuration)], { windowsHide: true });
            
            console.log('[Speech]: Transcribing the requested recording.');

            // Send the audio file to OpenAI's ears
            const audioFile = fs.createReadStream(fileName);
            const transcription = await this.client.audio.transcriptions.create({
                model: "gpt-4o-mini-transcribe", // Upgraded to the faster mini model you found!
                file: audioFile,
                response_format: "text"
            });

            return transcription as unknown as string;

        } catch {
            console.warn('[Speech]: Recording or transcription failed. Check microphone permission, optional SoX installation, and cloud credentials.');
            return ""; // Return empty string so the main loop doesn't crash completely
        } finally {
            await fs.promises.unlink(fileName).catch(() => undefined);
        }
    }
}
