import { parseConsent, requireConsent, requireCloudConsent, ConsentError } from '../privacy/ConsentState';
import { JsonLongTermMemory } from '../ltm/JsonLongTermMemory';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { OpenAI } from 'openai';
import { AetherialApp } from '../index/AetherialApp';
import { SystemHealthService } from '../module/SystemHealthService';
import { MemoryCategory, MemoryRecord, MemorySource } from '../ltm/ltm_interface';
import { toCompanionMode } from '../companion/CompanionProfile';
import { DEFAULT_GENERATED_COMPANION_PROFILE, generateCompanionProfile } from '../companion/CompanionIdentityGenerator';
import { COMPANION_MODES } from '../companion/GeneratedCompanionProfile';
import { getSafeTypeCastErrorMessage } from '../tts/TtsTypeCast';
import type { CompanionIdentityGeneratorInput } from '../companion/CompanionIdentityGenerator';
import type { GeneratedCompanionProfile } from '../companion/GeneratedCompanionProfile';
import { CompanionPresentationStore, isPresentationFallbackId, PresentationValidationError, validateLocalModelUrl } from '../companion/CompanionPresentation';
import { AvatarFramingStore, AvatarFramingError, DEFAULT_AVATAR_FRAMING, avatarFramingAssetKey } from '../companion/AvatarFramingStore';
import { toBodyBackend } from '../body/BodyFactory';
import { listLocalModels, readLocalAvatarAsset, readLocalAvatarThumbnail } from './LocalAvatarAssets';
import { audioDirectory, dataPath, resourcePath } from '../config/Paths';
import { DesktopSettingsStore } from './DesktopSettings';
import { guardLocalRequest } from './RequestSecurity';
import { StudyError, StudyService } from '../study/StudyService';
import { StudyRecordStore } from '../study/StudyRecordStore';
import { SkillActionRouter } from '../actions/SkillActionRouter';
import { TaskStore } from '../tasks/TaskStore';
import type { DashboardTask } from '../tasks/TaskStore';
import type { ConsentState } from '../privacy/ConsentState';
import { studyExpression } from '../body/StudyExpression';
import { WardrobeStore, WardrobeValidationError } from '../wardrobe/WardrobeStore';

const DEFAULT_PORT = 3000;
const PORT = Number(process.env['PORT'] ?? DEFAULT_PORT);
const MAX_PORT_FALLBACKS = 10;
const DESKTOP = process.env['GEPETTO_DESKTOP'] === '1';
const PUBLIC_DIR = resourcePath('source', 'web', 'public');
const TMP_DIR = dataPath('tmp');
const MEMORY_PATH = dataPath('data', 'ltm', 'memories.jsonl');
const memoryStore = new JsonLongTermMemory(MEMORY_PATH);
const TASKS_PATH = dataPath('data', 'dashboard', 'tasks.json');
const COMPANION_PROFILE_PATH = dataPath('data', 'companion', 'generated-profile.json');
const desktopSettings = new DesktopSettingsStore();
type HostMessage = { type: string; path?: string; requestId?: string; credentials?: { openai?: string; typecast?: string } };
const parentPort = (process as NodeJS.Process & { parentPort?: { postMessage(value: unknown): void; on(event: string, listener: (event: { data: HostMessage }) => void): void } }).parentPort;
function notifyHost(value: object): void { parentPort?.postMessage(value); if (process.send) process.send(value); }
const OBS_SOURCE_NAME = process.env['OBS_SOURCE_NAME'] ?? 'Display Capture';
const OBS_SOURCE_LABEL = `OBS ${OBS_SOURCE_NAME}`;
const healthService = new SystemHealthService();
let app = new AetherialApp();
const presentationStore = new CompanionPresentationStore();
const wardrobeStore = new WardrobeStore();
const avatarFramingStore = new AvatarFramingStore();
let isReady = false;
let initialization: Promise<void> | undefined;
let voiceTestBusy = false;
let currentGeneratedProfile: GeneratedCompanionProfile | undefined;
let latestVision: { image?: string; capturedAt?: string; source: string; status: string } = {
    source: OBS_SOURCE_LABEL,
    status: 'No screen context has been captured in this web session yet.',
};
const eventLog: DashboardLogEntry[] = [];

type DashboardLogEntry = {
    id: string;
    level: 'info' | 'warn' | 'error';
    message: string;
    createdAt: string;
};

const memoryCategories: MemoryCategory[] = [
    'user_profile',
    'projects',
    'language_learning',
    'coding_history',
    'emotional_preferences',
    'blocked_distractions',
    'startup_tasks',
    'robotics_design',
];

const memorySources: MemorySource[] = ['chat', 'manual', 'system', 'imported'];

const defaultTasks: DashboardTask[] = [
    {
        id: 'study-active-recall',
        title: 'Active recall study sprint',
        kind: 'study',
        details: 'Use Study Mode to turn one topic into questions, answers, and weak-point review.',
        done: false,
        createdAt: new Date(0).toISOString(),
    },
    {
        id: 'japanese-coach-sprint',
        title: 'Japanese coach sprint',
        kind: 'study',
        details: 'Practice vocabulary, grammar, sentence correction, and kana or kanji recall.',
        done: false,
        createdAt: new Date(0).toISOString(),
    },
    {
        id: 'build-one-mvp-improvement',
        title: 'Build one MVP improvement',
        kind: 'project',
        details: 'Choose one visible improvement, ship it, and verify the demo still builds.',
        done: false,
        createdAt: new Date(0).toISOString(),
    },
    {
        id: 'review-privacy-controls',
        title: 'Review privacy controls',
        kind: 'workflow',
        details: 'Confirm microphone, camera, screen context, memory, and local-first toggles match user consent.',
        done: false,
        createdAt: new Date(0).toISOString(),
    },
    {
        id: 'prepare-follow-up-message',
        title: 'Prepare follow-up message',
        kind: 'workflow',
        details: 'Draft the next update, investor note, or user-facing follow-up after the demo session.',
        done: false,
        createdAt: new Date(0).toISOString(),
    },
];

const taskStore = new TaskStore(TASKS_PATH, defaultTasks);
const study = new StudyService();
const studyRecords = new StudyRecordStore(dataPath('data', 'study', 'records.json'));
const studyActions = new SkillActionRouter({
    saveStudy: async (id, context) => studyRecords.save(study.record(id), context.consent),
    deleteStudy: async (id, context) => {
        if (!await studyRecords.delete(id, context.consent)) throw new Error('Study record not found.');
        return { deleted: true };
    },
    createTask: async (id, context) => {
        const record = await getStudyRecord(id, context.consent);
        // Only the fixed review suggestion is persisted to Tasks, never the student's answer.
        return taskStore.createStudyReview(record.id, record.nextReview.title,
            `${record.nextReview.details}\nSuggested review: ${record.nextReview.suggestedAt}`);
    },
});

async function getStudyRecord(id: string, consent: ConsentState) {
    try { return study.record(id); }
    catch (error) {
        if (!(error instanceof StudyError) || error.status !== 404) throw error;
        requireConsent(consent.study, 'Study record consent is required to read saved progress.');
        const record = (await studyRecords.list(consent)).find(item => item.id === id);
        if (!record) throw new StudyError('Study record not found.', 404);
        return record;
    }
}

const contentTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.webm': 'audio/webm',
    '.png': 'image/png',
    '.moc3': 'application/octet-stream',
    '.wasm': 'application/wasm',
    '.vert': 'text/plain; charset=utf-8',
    '.frag': 'text/plain; charset=utf-8',
    '.glsl': 'text/plain; charset=utf-8',
};

function addLog(level: DashboardLogEntry['level'], message: string): void {
    eventLog.unshift({ id: randomUUID(), level, message, createdAt: new Date().toISOString() });
    eventLog.splice(80);
}

async function ensureInitialized(): Promise<void> {
    if (isReady) {
        return;
    }
    initialization ??= app.init().catch(error => { initialization = undefined; throw error; });
    await initialization;
    isReady = true;
    addLog('info', 'CompanionOS runtime initialized for the Signal demo.');
}

async function parseBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += Buffer.byteLength(chunk);
        if (size > 16 * 1024 * 1024) throw new SyntaxError('Request body is too large.');
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    if (chunks.length === 0) {
        return {};
    }

    const raw = Buffer.concat(chunks).toString('utf8');
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) throw new SyntaxError('Expected a JSON object.');
    return value;
}

function respondJson(res: ServerResponse, statusCode: number, payload: unknown): void {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
}

function optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasStringField(record: Record<string, unknown>, key: string): boolean {
    return typeof record[key] === 'string' && record[key].trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string' && item.trim().length > 0);
}

function isModeInstructionRecord(value: unknown): boolean {
    return isRecord(value) && COMPANION_MODES.every((mode) => hasStringField(value, mode));
}

function presentationModeInput(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (![...COMPANION_MODES, 'eve', 'lyriel', 'rea'].includes(normalized)) {
        throw new PresentationValidationError('companionMode must be a supported companion mode.');
    }
    return normalized;
}

function isGeneratedCompanionProfile(value: unknown): value is GeneratedCompanionProfile {
    if (!isRecord(value)) {
        return false;
    }

    const origin = value['origin'];
    if (!isRecord(origin)) {
        return false;
    }

    return [
        'id',
        'name',
        'shortName',
        'classification',
        'affinity',
        'familiarMotif',
        'temperament',
        'appearance',
        'voiceStyle',
        'memoryStyle',
        'userNativeLanguage',
        'greetingAerilonian',
        'greetingEnglish',
        'safetyBoundary',
        'createdAt',
    ].every((field) => hasStringField(value, field))
        && origin['dimension'] === 'Dimension-7-Lyra'
        && hasStringField(origin, 'cityDistrict')
        && hasStringField(origin, 'homelandDescription')
        && value['nativeLanguage'] === 'Aerilonian'
        && isStringArray(value['knownLanguages'])
        && isStringArray(value['personalitySeed'])
        && isStringArray(value['dailyWorkflows'])
        && isModeInstructionRecord(value['modeInstructions']);
}

function companionGeneratorInputFromBody(body: Record<string, unknown>): CompanionIdentityGeneratorInput {
    const input: CompanionIdentityGeneratorInput = {};
    const userName = optionalString(body['userName']);
    const userNativeLanguage = optionalString(body['userNativeLanguage']);
    const seed = optionalString(body['seed']);
    const preferredTone = optionalString(body['preferredTone']);
    const preferredAffinity = optionalString(body['preferredAffinity']);

    if (userName !== undefined) {
        input.userName = userName;
    }
    if (userNativeLanguage !== undefined) {
        input.userNativeLanguage = userNativeLanguage;
    }
    if (seed !== undefined) {
        input.seed = seed;
    }
    if (preferredTone !== undefined) {
        input.preferredTone = preferredTone;
    }
    if (preferredAffinity !== undefined) {
        input.preferredAffinity = preferredAffinity;
    }

    return input;
}

async function loadSavedGeneratedProfile(): Promise<GeneratedCompanionProfile | undefined> {
    try {
        const profile = JSON.parse(await readFile(COMPANION_PROFILE_PATH, 'utf-8')) as unknown;
        if (isGeneratedCompanionProfile(profile)) {
            return profile;
        }

        addLog('warn', 'Saved generated companion profile is invalid; using default profile.');
        return undefined;
    } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
}

async function getCurrentGeneratedProfile(): Promise<GeneratedCompanionProfile> {
    if (currentGeneratedProfile) {
        return currentGeneratedProfile;
    }

    const savedProfile = await loadSavedGeneratedProfile();
    if (savedProfile) {
        currentGeneratedProfile = savedProfile;
        return savedProfile;
    }

    return DEFAULT_GENERATED_COMPANION_PROFILE;
}

async function saveGeneratedProfile(profile: GeneratedCompanionProfile): Promise<void> {
    currentGeneratedProfile = profile;
    await mkdir(dirname(COMPANION_PROFILE_PATH), { recursive: true });
    await writeFile(COMPANION_PROFILE_PATH, `${JSON.stringify(profile, null, 2)}\n`, 'utf-8');
}

function extensionFromMimeType(mimeType: string): string {
    if (mimeType.includes('webm')) {
        return 'webm';
    }
    if (mimeType.includes('ogg')) {
        return 'ogg';
    }
    if (mimeType.includes('wav')) {
        return 'wav';
    }
    if (mimeType.includes('mpeg')) {
        return 'mp3';
    }
    return 'webm';
}

async function transcribeAudio(audioBase64: string, mimeType: string): Promise<string> {
    const audioPayload = audioBase64.includes(',') ? audioBase64.split(',')[1] ?? '' : audioBase64;

    if (!audioPayload) {
        throw new Error('Audio payload is empty.');
    }

    const extension = extensionFromMimeType(mimeType);
    await mkdir(TMP_DIR, { recursive: true });
    const tempFile = join(TMP_DIR, `webgui-audio-${randomUUID()}.${extension}`);

    await writeFile(tempFile, Buffer.from(audioPayload, 'base64'));

    try {
        const transcribeClient = new OpenAI({ apiKey: process.env['OPENAI_API_KEY'] });
        const transcription = await transcribeClient.audio.transcriptions.create({
            model: 'gpt-4o-mini-transcribe',
            file: createReadStream(tempFile),
            response_format: 'text',
        });

        return String(transcription).trim();
    } finally {
        await unlink(tempFile).catch(() => {
            // no-op cleanup
        });
    }
}

async function loadMemories(): Promise<MemoryRecord[]> { return memoryStore.query({ limit: Number.MAX_SAFE_INTEGER }); }

function toMemoryCategory(value: unknown): MemoryCategory {
    return memoryCategories.includes(value as MemoryCategory) ? value as MemoryCategory : 'projects';
}

function toMemorySource(value: unknown): MemorySource {
    return memorySources.includes(value as MemorySource) ? value as MemorySource : 'manual';
}

function toDashboardTaskKind(value: unknown): DashboardTask['kind'] {
    switch (value) {
        case 'study':
        case 'workflow':
        case 'project':
        case 'startup':
            return value;
        default:
            return 'workflow';
    }
}

async function handleMemory(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/api/memory') {
        return false;
    }

    if (req.method === 'GET') {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const category = url.searchParams.get('category');
        const text = url.searchParams.get('text')?.trim().toLowerCase();
        const memories = (await loadMemories()).filter((memory) => {
            if (category && category !== 'all' && memory.category !== category) {
                return false;
            }
            if (text && !memory.content.toLowerCase().includes(text)) {
                return false;
            }
            return true;
        });
        respondJson(res, 200, { categories: memoryCategories, memories });
        return true;
    }

    if (req.method === 'POST') {
        const body = await parseBody(req);
        const content = typeof body['content'] === 'string' ? body['content'].trim() : '';
        if (!content) {
            respondJson(res, 400, { error: 'Memory content is required.' });
            return true;
        }

        const memory = await memoryStore.store({
            category: toMemoryCategory(body['category']), content,
            confidence: Number.isFinite(body['confidence']) ? Number(body['confidence']) : 0.75,
            source: toMemorySource(body['source']),
        });
        addLog('info', `Memory added in ${memory.category}.`);
        respondJson(res, 201, { memory });
        return true;
    }

    if (req.method === 'PATCH' || req.method === 'DELETE') {
        const body = await parseBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
            respondJson(res, 400, { error: 'A valid memory UUID is required.' }); return true;
        }
        if (req.method === 'DELETE') {
            const deleted = await memoryStore.delete(id);
            if (deleted) addLog('info', 'Memory deleted by user.');
            respondJson(res, deleted ? 200 : 404, deleted ? { deleted } : { error: 'Memory not found.' }); return true;
        }
        const content = typeof body['content'] === 'string' ? body['content'].trim() : '';
        if (!content) { respondJson(res, 400, { error: 'Memory content is required.' }); return true; }
        const memory = await memoryStore.update(id, {
            content, category: toMemoryCategory(body['category']), source: toMemorySource(body['source']),
            confidence: Number.isFinite(body['confidence']) ? Number(body['confidence']) : 0.75,
        });
        if (memory) addLog('info', `Memory updated in ${memory.category}.`);
        respondJson(res, memory ? 200 : 404, memory ? { memory } : { error: 'Memory not found.' }); return true;
    }

    respondJson(res, 405, { error: 'Method not allowed.' });
    return true;
}

async function handleTasks(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    if (req.url !== '/api/tasks') {
        return false;
    }

    if (req.method === 'GET') {
        respondJson(res, 200, { tasks: await taskStore.list() });
        return true;
    }

    if (req.method === 'POST') {
        const body = await parseBody(req);
        const title = typeof body['title'] === 'string' ? body['title'].trim() : '';
        const details = typeof body['details'] === 'string' ? body['details'].trim() : '';
        if (!title || title.length > 300 || details.length > 10000) {
            respondJson(res, 400, { error: 'Task title is required (up to 300 characters); details allow up to 10000 characters.' });
            return true;
        }

        const task = await taskStore.create({
            title,
            kind: toDashboardTaskKind(body['kind']),
            details,
        });
        addLog('info', `Task created: ${task.title}.`);
        respondJson(res, 201, { task });
        return true;
    }

    if (req.method === 'PATCH') {
        const body = await parseBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        if (typeof body['done'] !== 'boolean') {
            respondJson(res, 400, { error: 'Task completion must be a boolean.' }); return true;
        }
        const task = await taskStore.setDone(id, body['done']);
        if (!task) {
            respondJson(res, 404, { error: 'Task not found.' });
            return true;
        }
        addLog('info', `Task ${task.done ? 'completed' : 'reopened'}: ${task.title}.`);
        respondJson(res, 200, { task });
        return true;
    }

    respondJson(res, 405, { error: 'Method not allowed.' });
    return true;
}

async function handleStudy(req: IncomingMessage, res: ServerResponse, consent: ConsentState): Promise<boolean> {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (!path.startsWith('/api/study/')) return false;
    if (path === '/api/study/topics' && req.method === 'GET') {
        respondJson(res, 200, { topics: study.topics() }); return true;
    }
    if (path === '/api/study/session' && req.method === 'POST') {
        const body = await parseBody(req);
        respondJson(res, 201, { session: study.start(body['topic']), avatar: studyExpression('question') }); return true;
    }
    if (path === '/api/study/answer' && req.method === 'POST') {
        const body = await parseBody(req);
        const record = study.answer(body['sessionId'], body['answer']);
        respondJson(res, 200, { record, avatar: studyExpression('feedback', record.score === record.maxScore) }); return true;
    }
    if (path === '/api/study/records' && req.method === 'GET') {
        respondJson(res, 200, { records: await studyRecords.list(consent) }); return true;
    }
    if (path === '/api/study/actions' && req.method === 'POST') {
        const { approved, ...action } = await parseBody(req);
        const outcome = await studyActions.execute(action, { consent, approved: approved === true });
        const status = outcome.status === 'succeeded' ? 200 : outcome.status === 'denied' ? 403
            : outcome.status === 'approval_required' ? 409 : 500;
        respondJson(res, status, outcome); return true;
    }
    if (path === '/api/study/audit' && req.method === 'GET') {
        respondJson(res, 200, { outcomes: studyActions.audit() }); return true;
    }
    respondJson(res, 405, { error: 'Unsupported study endpoint or method.' }); return true;
}

async function handleVision(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    if (req.url === '/api/vision' && req.method === 'GET') {
        respondJson(res, 200, latestVision);
        return true;
    }

    if (req.url === '/api/vision/capture' && req.method === 'POST') {
        try {
            await ensureInitialized();
            const image = await app.captureVision(requestConsent(req));
            latestVision = image
                ? { image, capturedAt: new Date().toISOString(), source: OBS_SOURCE_LABEL, status: 'Captured latest OBS/screen context.' }
                : { source: OBS_SOURCE_LABEL, status: `OBS capture unavailable. Check OBS WebSocket and OBS_SOURCE_NAME (currently "${OBS_SOURCE_NAME}").` };
            addLog(image ? 'info' : 'warn', latestVision.status);
            respondJson(res, image ? 200 : 503, image ? latestVision : { ...latestVision, error: latestVision.status });
            return true;
        } catch {
            const status = 'Vision capture is unavailable. Chat and voice remain available.';
            latestVision = { source: OBS_SOURCE_LABEL, status };
            addLog('warn', status);
            console.warn(`[Vision]: ${status}`);
            respondJson(res, 503, { ...latestVision, error: status });
            return true;
        }
    }

    return false;
}

async function handleCompanionProfile(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (!pathname.startsWith('/api/companion/')) {
        return false;
    }

    try {
        if (pathname === '/api/companion/presentation') {
            const url = new URL(req.url ?? '/', 'http://localhost');
            const profile = await getCurrentGeneratedProfile();
            let modeInput = presentationModeInput(url.searchParams.get('companionMode'));
            let profileId = url.searchParams.get('profileId') ?? profile.id;
            if (req.method === 'POST') {
                const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
                if (!local || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
                    respondJson(res, 403, { error: 'Presentation changes require a local same-origin client.' });
                    return true;
                }
                const body = await parseBody(req);
                if ('companionMode' in body) modeInput = presentationModeInput(body['companionMode']);
                if (body['profileId'] !== undefined && typeof body['profileId'] !== 'string') {
                    throw new PresentationValidationError('profileId must be a string.');
                }
                profileId = typeof body['profileId'] === 'string' ? body['profileId'] : profile.id;
                if (profileId !== profile.id && !isPresentationFallbackId(profileId)) {
                    throw new PresentationValidationError('Select the current companion profile or a known mode/legacy fallback.');
                }
                await presentationStore.update(profileId, body);
            } else if (req.method !== 'GET') {
                respondJson(res, 405, { error: 'Method not allowed.' });
                return true;
            }
            if (profileId !== profile.id && !isPresentationFallbackId(profileId)) {
                throw new PresentationValidationError('Select the current companion profile or a known mode/legacy fallback.');
            }
            const mode = toCompanionMode(modeInput ?? (isPresentationFallbackId(profileId) ? profileId.split(':')[1] : undefined));
            const basePresentation = await presentationStore.get(profileId, mode);
            respondJson(res, 200, { ...await wardrobeStore.resolve(basePresentation), baseModelUrl: basePresentation.modelUrl, backend: toBodyBackend(process.env['ROBOT_BODY_BACKEND']) });
            return true;
        }

        if (pathname === '/api/companion/profile' && req.method === 'GET') {
            respondJson(res, 200, await getCurrentGeneratedProfile());
            return true;
        }

        if (pathname === '/api/companion/generate' && req.method === 'POST') {
            const body = await parseBody(req);
            const profile = generateCompanionProfile(companionGeneratorInputFromBody(body));
            await saveGeneratedProfile(profile);
            addLog('info', 'Generated companion profile saved.');
            respondJson(res, 200, profile);
            return true;
        }

        if (pathname === '/api/companion/profile' && req.method === 'POST') {
            const body = await parseBody(req);
            if (!isGeneratedCompanionProfile(body)) {
                respondJson(res, 400, { error: 'A valid GeneratedCompanionProfile is required.' });
                return true;
            }

            await saveGeneratedProfile(body);
            addLog('info', 'Generated companion profile updated.');
            respondJson(res, 200, body);
            return true;
        }
    } catch (error) {
        if (error instanceof PresentationValidationError || error instanceof SyntaxError) {
            respondJson(res, 400, { error: error instanceof SyntaxError ? 'Malformed JSON.' : error.message });
            return true;
        }
        console.error('Failed to handle companion profile request.');
        addLog('error', 'Generated companion profile request failed.');
        respondJson(res, 500, { error: 'Failed to handle generated companion profile request.' });
        return true;
    }

    if (pathname === '/api/companion/profile' || pathname === '/api/companion/generate') {
        respondJson(res, 405, { error: 'Method not allowed.' });
        return true;
    }

    respondJson(res, 404, { error: 'Companion API endpoint not found.' });
    return true;
}

function requestConsent(req: IncomingMessage): ConsentState {
    const header = req.headers['x-companion-consent'];
    const requested = parseConsent(typeof header === 'string' ? JSON.parse(header) : undefined);
    if (!DESKTOP) return requested;
    const allowed = desktopSettings.get().consent;
    return { microphone: allowed.microphone && requested.microphone, camera: allowed.camera && requested.camera,
        screen: allowed.screen && requested.screen, memory: allowed.memory && requested.memory,
        study: requested.study, // Fresh per-visit request consent; never restored from disk.
        localFirst: allowed.localFirst || requested.localFirst };
}

async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const consent = requestConsent(req);
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/api/appearance/framing') {
        try {
            if (!['GET', 'POST'].includes(req.method || '')) { respondJson(res, 405, { error: 'Method not allowed.' }); return true; }
            const url = new URL(req.url || '/', 'http://localhost');
            const body = req.method === 'POST' ? await parseBody(req) : {};
            if (Object.keys(body).some(key => !['profileId', 'companionMode', 'modelUrl', 'assetKey', 'framing'].includes(key))) {
                respondJson(res, 400, { error: 'Unknown character framing field.' }); return true;
            }
            const mode = presentationModeInput(body['companionMode'] ?? url.searchParams.get('companionMode'));
            const profile = await getCurrentGeneratedProfile();
            const base = await presentationStore.get(profile.id, mode);
            const effective = await wardrobeStore.resolve(base);
            const requestedModel = req.method === 'POST' ? body['modelUrl'] : url.searchParams.get('modelUrl');
            const modelUrl = requestedModel === null || requestedModel === undefined ? effective.modelUrl : validateLocalModelUrl(requestedModel);
            const modelRoot = () => process.env['LIVE2D_MODELS_DIR'] || dataPath('data', 'live2d', 'models');
            if (req.method === 'GET') {
                let assetKey: string;
                try {
                    if (!modelUrl) throw new Error('No current character.');
                    assetKey = await avatarFramingAssetKey(profile.id, modelRoot(), modelUrl);
                } catch {
                    respondJson(res, 200, { profileId: profile.id, modelUrl, assetKey: null, enabled: false, framing: DEFAULT_AVATAR_FRAMING,
                        message: 'Load an available authorized character before saving its framing.' }); return true;
                }
                respondJson(res, 200, { profileId: profile.id, modelUrl, assetKey, enabled: true, framing: await avatarFramingStore.get(assetKey) }); return true;
            }
            if (body['profileId'] !== profile.id || typeof body['assetKey'] !== 'string' || !modelUrl || modelUrl !== effective.modelUrl || !('framing' in body)) {
                respondJson(res, 409, { error: 'The current character or library changed. Reload its framing before saving.' }); return true;
            }
            const assetKey = body['assetKey'];
            const framing = await avatarFramingStore.update(assetKey, body['framing'], async () => {
                try {
                    const current = await getCurrentGeneratedProfile();
                    const saved = await presentationStore.get(current.id, mode);
                    const visible = await wardrobeStore.resolve(saved);
                    return current.id === profile.id && visible.modelUrl === modelUrl
                        && await avatarFramingAssetKey(current.id, modelRoot(), modelUrl) === assetKey;
                } catch { return false; }
            });
            respondJson(res, 200, { profileId: profile.id, modelUrl, assetKey, enabled: true, framing });
        } catch (error) {
            const status = error instanceof AvatarFramingError ? error.status : error instanceof PresentationValidationError || error instanceof SyntaxError ? 400 : 500;
            respondJson(res, status, { error: error instanceof AvatarFramingError || error instanceof PresentationValidationError ? error.message : 'Character framing could not be saved or read. Existing settings are kept.' });
        }
        return true;
    }
    if (['/api/wardrobe', '/api/wardrobe/preview', '/api/wardrobe/equip'].includes(path)) {
        try {
            const profile = await getCurrentGeneratedProfile();
            const body = req.method === 'POST' ? await parseBody(req) : {};
            if (body['profileId'] !== undefined && body['profileId'] !== profile.id) throw new WardrobeValidationError('The companion changed. Reopen the wardrobe for your current companion.');
            const mode = presentationModeInput(body['companionMode'] ?? new URL(req.url || '/', 'http://localhost').searchParams.get('companionMode'));
            const base = await presentationStore.get(profile.id, mode);
            if (path === '/api/wardrobe' && req.method === 'GET') {
                respondJson(res, 200, { ...await wardrobeStore.catalog(base), profileId: profile.id }); return true;
            }
            if (req.method !== 'POST' || path === '/api/wardrobe') { respondJson(res, 405, { error: 'Method not allowed.' }); return true; }
            const id = body['variantId'];
            if (typeof id !== 'string' && !(id === null && path === '/api/wardrobe/equip')) throw new WardrobeValidationError('Choose a local outfit from this companion’s wardrobe.');
            const presentation = path === '/api/wardrobe/preview'
                ? await wardrobeStore.validate(base, id as string)
                : await wardrobeStore.equip(base, id as string | null);
            respondJson(res, 200, { presentation: { ...presentation, backend: toBodyBackend(process.env['ROBOT_BODY_BACKEND']) } }); return true;
        } catch (error) {
            respondJson(res, error instanceof WardrobeValidationError || error instanceof PresentationValidationError ? 400 : 500,
                { error: error instanceof WardrobeValidationError || error instanceof PresentationValidationError ? error.message : 'The local wardrobe could not be opened. Check its manifest and authorized model folder.' });
            return true;
        }
    }
    if (path === '/api/ready' && req.method === 'GET') {
        respondJson(res, 200, { ready: true }); return true;
    }
    if ((path === '/api/appearance/models' || (DESKTOP && path === '/api/desktop/models')) && req.method === 'GET') {
        try { respondJson(res, 200, { models: await listLocalModels(process.env['LIVE2D_MODELS_DIR'] || dataPath('data', 'live2d', 'models')) }); }
        catch { respondJson(res, 200, { models: [], message: 'Choose an authorized model folder to see your models.' }); }
        return true;
    }
    if (DESKTOP && path === '/api/desktop/settings') {
        if (req.method === 'POST') {
            const body = await parseBody(req);
            const settings = await desktopSettings.update(body);
            notifyHost({ type: 'consent', consent: settings.consent });
        } else if (req.method !== 'GET') { respondJson(res, 405, { error: 'Method not allowed.' }); return true; }
        respondJson(res, 200, { ...desktopSettings.get(), credentials: { openai: Boolean(process.env['OPENAI_API_KEY']), typecast: Boolean(process.env['TYPECAST_API_KEY']) } });
        return true;
    }
    if (path === '/api/memory') requireConsent(consent.memory, 'Memory consent is required.');
    if (path === '/api/vision' || path === '/api/vision/capture') requireConsent(consent.screen, 'Screen consent is required.');
    if (path === '/api/transcribe') requireConsent(consent.microphone, 'Microphone consent is required.');
    if (['/api/message', '/api/transcribe', '/api/voice/test'].includes(path)) requireCloudConsent(consent);

    if (path === '/api/transcribe' && !process.env['OPENAI_API_KEY']) {
        respondJson(res, 503, {
            error: 'Cloud transcription needs an OpenAI API key. Open Desktop setup to add one.'
        });
        return true;
    }

    if (await handleStudy(req, res, consent)) return true;

    if (path === '/api/avatar' && req.method === 'GET') {
        respondJson(res, 200, { avatar: app.avatar.current, avatarBackend: toBodyBackend(process.env['ROBOT_BODY_BACKEND']) });
        return true;
    }

    if (path === '/api/avatar' && req.method === 'POST') {
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
        if (!local || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
            respondJson(res, 403, { error: 'Avatar events require a local same-origin client.' });
            return true;
        }
        const body = await parseBody(req);
        if (body['event'] === 'begin') {
            requireCloudConsent(consent);
            if (voiceTestBusy || app.isProcessing || app.avatar.current.activity !== 'idle') {
                respondJson(res, 409, { error: 'An interaction is active. Interrupt it or wait before retrying.' });
                return true;
            }
            if (body['activity'] === 'listening') requireConsent(consent.microphone, 'Microphone consent is required.');
            await ensureInitialized();
            if (voiceTestBusy || app.isProcessing || app.avatar.current.activity !== 'idle') {
                respondJson(res, 409, { error: 'An interaction is active. Please retry.' });
                return true;
            }
            const interactionId = await app.avatar.begin(body['activity'] === 'listening' ? 'listening' : 'thinking');
            respondJson(res, 200, { interactionId, avatar: app.avatar.current });
        } else {
            const accepted = await app.avatar.event(optionalString(body['interactionId']) ?? '', optionalString(body['event']) ?? '');
            respondJson(res, 200, { accepted, avatar: app.avatar.current });
        }
        return true;
    }

    if (await handleCompanionProfile(req, res)) {
        return true;
    }

    if (await handleMemory(req, res)) {
        return true;
    }

    if (await handleTasks(req, res)) {
        return true;
    }

    if (await handleVision(req, res)) {
        return true;
    }

    if (req.url === '/api/status' && req.method === 'GET') {
        const health = await healthService.check(isReady);
        respondJson(res, 200, { online: true, ready: isReady, avatar: app.avatar.current, avatarBackend: toBodyBackend(process.env['ROBOT_BODY_BACKEND']), health, logs: eventLog });
        return true;
    }

    if (req.url === '/api/voice/test' && req.method === 'POST') {
        const body = await parseBody(req);
        const interactionId = optionalString(body['interactionId']);
        if (voiceTestBusy || app.isProcessing || (interactionId ? !app.avatar.isCurrent(interactionId) : app.avatar.current.activity !== 'idle')) {
            respondJson(res, 409, { error: 'Finish or interrupt the current interaction first.' }); return true;
        }
        voiceTestBusy = true;
        try {
            await ensureInitialized();
            const profile = await getCurrentGeneratedProfile();
            const mode = toCompanionMode(body['companionMode'] ?? body['mode']);
            const result = await app.generateVoiceTest(consent, profile.id, mode);
            if (interactionId && !app.avatar.preparePlayback(interactionId)) throw new Error('Voice test cancelled');
            const message = 'Voice test generated.';
            addLog('info', `${message}${result.retriedWithoutPrompt ? ' Retry without prompt was used.' : ''}`);
            respondJson(res, 200, { success: true, message, audioUrl: result.audioUrl, avatar: app.avatar.current });
            return true;
        } catch (error) {
            if (interactionId) await app.avatar.reset(interactionId);
            const safeError = getSafeTypeCastErrorMessage(error);
            addLog('warn', `Voice test failed: ${safeError}`);
            respondJson(res, 200, { success: false, error: safeError, avatar: app.avatar.current });
            return true;
        } finally { voiceTestBusy = false; }
    }

    if (req.url === '/api/transcribe' && req.method === 'POST') {
        try {
            if (!process.env['OPENAI_API_KEY']) {
                respondJson(res, 500, { error: 'OPENAI_API_KEY is not configured on the server.' });
                return true;
            }

            const body = await parseBody(req);
            const audioBase64 = typeof body['audioBase64'] === 'string' ? body['audioBase64'] : '';
            const mimeType = typeof body['mimeType'] === 'string' ? body['mimeType'] : 'audio/webm';

            if (!audioBase64) {
                respondJson(res, 400, { error: 'audioBase64 is required.' });
                return true;
            }

            const text = await transcribeAudio(audioBase64, mimeType);
            respondJson(res, 200, { text });
            return true;
        } catch (error) {
            console.error('Audio transcription failed. Check your credential, connection and cloud permission.');
            respondJson(res, 500, { error: 'Failed to transcribe audio.' });
            return true;
        }
    }

    if (req.url === '/api/message' && req.method === 'POST') {
        try {
            const body = await parseBody(req);
            const legacyPrompt = typeof body['prompt'] === 'string' ? body['prompt'].trim() : '';
            const message = typeof body['message'] === 'string' ? body['message'].trim() : '';
            const prompt = legacyPrompt || message;
            const image = typeof body['image'] === 'string' ? body['image'] : undefined;
            const requestScreenContext = body['useScreenContext'] === true || body['captureScreen'] === true;
            const modeInput = optionalString(body['mode']) ?? optionalString(body['companionMode']);
            const mode = toCompanionMode(modeInput);
            const companionProfile = await getCurrentGeneratedProfile();

            if (!prompt && !image) {
                respondJson(res, 400, { error: 'Prompt or image is required.' });
                return true;
            }


            requireConsent(!image || consent.camera, 'Camera/visual consent is required for uploaded images.');
            requireConsent(!requestScreenContext || consent.screen, 'Screen consent is required.');

            if (!process.env['OPENAI_API_KEY']) {
                respondJson(res, 503, {
                    error: 'Cloud chat needs an OpenAI API key. Open Desktop setup to add one, or keep using local tasks and settings.'
            });
            return true;
        }

        await ensureInitialized();

            if (voiceTestBusy) throw new Error('Voice test is still processing');
            const interactionId = optionalString(body['interactionId']);
            if (app.isProcessing || (!interactionId && app.avatar.current.activity !== 'idle')) {
                respondJson(res, 409, { error: 'An interaction is active. Please retry.' });
                return true;
            }
            const result = await app.interact(prompt, 'text', image, mode, companionProfile, requestScreenContext, consent, interactionId, body['audioEnabled'] !== false);
            addLog(result.success ? 'info' : 'warn', `Chat interaction ${result.success ? 'completed' : 'failed'} in ${mode} mode.`);
            respondJson(res, 200, { ...result, mode, avatar: app.avatar.current });
            return true;
        } catch (error) {
            if (error instanceof ConsentError) { respondJson(res, 403, { error: error.message }); return true; }
            console.error('Chat processing failed. Check your credential, connection and model access.');
            addLog('error', 'Chat interaction failed.');
            respondJson(res, 500, { error: 'Failed to process the message.' });
            return true;
        }
    }

    return false;
}

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestPath = new URL(req.url ?? '/index.html', 'http://localhost').pathname;
    const assetPrefix = requestPath.startsWith('/models/') ? '/models/' : requestPath.startsWith('/live2d/') ? '/live2d/' : undefined;
    if (assetPrefix) {
        try {
            const root = assetPrefix === '/models/'
                ? process.env['LIVE2D_MODELS_DIR'] || dataPath('data', 'live2d', 'models')
                : process.env['GEPETTO_LIVE2D_RUNTIME_DIR'] || join(PUBLIC_DIR, 'live2d');
            const thumbnail = assetPrefix === '/models/' && new URL(req.url ?? '/', 'http://localhost').searchParams.get('thumbnail') === '1';
            const asset = thumbnail
                ? await readLocalAvatarThumbnail(root, requestPath.slice(assetPrefix.length))
                : await readLocalAvatarAsset(root, requestPath.slice(assetPrefix.length), assetPrefix === '/models/' ? 'model' : 'sdk');
            res.writeHead(200, { 'Content-Type': asset.plainText ? 'text/plain; charset=utf-8' : contentTypes[asset.extension] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
            res.end(asset.data);
        } catch {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Avatar asset not found.');
        }
        return;
    }
    const requested = requestPath === '/' ? '/index.html' : requestPath;
    const publicFiles = new Set(['index.html', 'styles.css', 'app.js', 'appearance-studio.js', 'character-framing.js', 'avatar-lifecycle.js', 'live2d-renderer.js', 'workspace-navigation.js', 'desktop-setup.js', 'study-session.js', 'wardrobe.js']);
    const fileName = requested.slice(1);
    const audioFile = /^eve_voice(?:_local)?\.(?:wav|mp3|ogg|webm)$/.test(fileName);
    if (!publicFiles.has(fileName) && !audioFile) { res.writeHead(404); res.end('Not Found'); return; }
    const filePath = join(audioFile ? audioDirectory() : PUBLIC_DIR, fileName);

    try {
        const data = await readFile(filePath);
        const contentType = contentTypes[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
    }
}

function listenOnPort(server: Server, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
            server.off('listening', onListening);
            reject(error);
        };
        const onListening = () => {
            server.off('error', onError);
            resolve();
        };

        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
    });
}

async function listenWithPortFallback(server: Server, preferredPort: number): Promise<void> {
    for (let offset = 0; offset <= MAX_PORT_FALLBACKS; offset += 1) {
        const port = preferredPort + offset;

        try {
            await listenOnPort(server, port);
            const fallbackNote = port === preferredPort ? '' : ` (preferred port ${preferredPort} was busy)`;
            const address = server.address();
            const actualPort = typeof address === 'object' && address ? address.port : port;
            const message = `Gepetto CompanionOS dashboard available at http://localhost:${actualPort}${fallbackNote}`;
            addLog(port === preferredPort ? 'info' : 'warn', message);
            console.log(`🌐 ${message}`);
            return;
        } catch (error) {
            const nodeError = error as NodeJS.ErrnoException;
            if (nodeError.code !== 'EADDRINUSE' || offset === MAX_PORT_FALLBACKS) {
                throw error;
            }

            addLog('warn', `Port ${port} is already in use; trying ${port + 1}.`);
        }
    }
}

async function main(): Promise<void> {
    if (DESKTOP && (process.env['GEPETTO_SESSION_TOKEN'] || '').length < 32) throw new Error('A private desktop session token is required.');
    if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65525) throw new Error('Invalid local server port.');
    if (DESKTOP) await desktopSettings.load();
    const server = createServer(async (req, res) => {
        try {
            if (!guardLocalRequest(req, res)) return;
            const wasApiHandled = await handleApi(req, res);
            if (wasApiHandled) return;
            await serveStatic(req, res);
        } catch (error) {
            const status = error instanceof ConsentError ? 403 : error instanceof StudyError ? error.status : error instanceof SyntaxError ? 400 : 500;
            respondJson(res, status, { error: error instanceof ConsentError || error instanceof StudyError ? error.message : status === 400 ? 'Malformed JSON.' : 'Request failed.' });
        }
    });

    let stopping = false;
    const shutdown = async () => {
        if (stopping) return;
        stopping = true;
        server.close();
        server.closeAllConnections();
        await app.shutdown();
        process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    async function hostMessage(message: HostMessage): Promise<void> {
        if (message.type === 'shutdown') { await shutdown(); return; }
        if (message.type === 'credentials' && message.credentials) {
            // Finish initialization before replacing provider objects. Do not interrupt an in-flight request.
            if (initialization) await initialization.catch(() => undefined);
            if (app.isProcessing || voiceTestBusy) {
                addLog('warn', 'Credentials saved. Restart after the current interaction to apply them.');
                notifyHost({ type: 'credentialsApplied', requestId: message.requestId, applied: false }); return;
            }
            await app.shutdown();
            app = new AetherialApp();
            initialization = undefined; isReady = false;
            for (const [field, name] of [['openai', 'OPENAI_API_KEY'], ['typecast', 'TYPECAST_API_KEY']] as const) {
                const value = message.credentials[field];
                if (typeof value === 'string') { if (value) process.env[name] = value; else delete process.env[name]; }
            }
            notifyHost({ type: 'credentialsApplied', requestId: message.requestId, applied: true });
        }
        if (message.type === 'modelDirectory' && message.path) {
            process.env['LIVE2D_MODELS_DIR'] = message.path;
            notifyHost({ type: 'assetDirectoryApplied', requestId: message.requestId, kind: 'model', applied: true });
        }
        if (message.type === 'runtimeDirectory' && message.path) {
            process.env['GEPETTO_LIVE2D_RUNTIME_DIR'] = message.path;
            notifyHost({ type: 'assetDirectoryApplied', requestId: message.requestId, kind: 'runtime', applied: true });
        }
        if (message.type === 'reloadData') currentGeneratedProfile = undefined;
    }
    parentPort?.on('message', event => { hostMessage(event.data).catch(() => addLog('error', 'Desktop settings could not be applied. Restart the app.')); });
    process.on('message', message => { hostMessage(message as HostMessage).catch(() => undefined); });
    // The utility process must not survive a crashed host. Parent PID is not a secret.
    const hostPid = Number(process.env['GEPETTO_HOST_PID']);
    if (DESKTOP && hostPid > 0) setInterval(() => { try { process.kill(hostPid, 0); } catch { void shutdown(); } }, 2000).unref();

    addLog('info', 'Gepetto CompanionOS web dashboard booting.');
    await listenWithPortFallback(server, PORT);
    const address = server.address();
    notifyHost({ type: 'ready', port: typeof address === 'object' && address ? address.port : PORT });
    if (DESKTOP) notifyHost({ type: 'consent', consent: desktopSettings.get().consent });
}

main().catch(async () => {
    console.error('CompanionOS could not start its local workspace. Check storage access and restart.');
    await app.shutdown();
    process.exit(1);
});
