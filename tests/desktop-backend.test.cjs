const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawn } = require('node:child_process');
const { DEFAULT_CONSENT } = require('../dist/privacy/ConsentState');

const repository = resolve(__dirname, '..');
const sessionToken = 'desktop-integration-session-do-not-log';
const cloudSecret = 'desktop-integration-cloud-do-not-log';

// Use raw HTTP so Host and fetch metadata attacks exercise the server rather
// than being normalized or rejected by a browser's networking implementation.
function request(address, path, options = {}) {
  const { method = 'GET', body, headers = {}, authenticated = true } = options;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolveResponse, reject) => {
    const req = http.request(address + path, {
      method,
      headers: {
        ...(authenticated ? { 'X-Gepetto-Session': sessionToken } : {}),
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
        ...headers,
      },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolveResponse({
        status: res.statusCode, headers: res.headers, text,
        json: () => JSON.parse(text),
      }));
      res.on('error', reject);
    });
    req.setTimeout(5000, () => req.destroy(new Error('Desktop HTTP request timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

async function startBackend(cwd, userData) {
  const child = spawn(process.execPath, [join(repository, 'dist', 'web', 'server.js')], {
    cwd,
    env: {
      ...process.env,
      GEPETTO_DESKTOP: '1', GEPETTO_DATA_DIR: userData,
      GEPETTO_RESOURCE_DIR: repository, GEPETTO_SESSION_TOKEN: sessionToken,
      PORT: '0', ROBOT_BODY_BACKEND: 'native', LIVE2D_MODEL_URL: '',
      LIVE2D_MODELS_DIR: join(userData, 'data', 'live2d', 'models'),
      OPENAI_API_KEY: cloudSecret, TYPECAST_API_KEY: '', OBS_PASSWORD: '',
      AUTO_CAPTURE_OBS: '', ENABLE_LOCAL_TTS_FALLBACK: '',
      COMPANION_VOICE_ID: '', COMPANION_VOICE_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let logs = '';
  const address = await new Promise((resolveAddress, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Desktop backend startup timed out')); }, 15000);
    const done = value => { clearTimeout(timeout); resolveAddress(value); };
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Desktop backend exited during startup (${code})`)); });
    child.stdout.on('data', chunk => {
      logs += String(chunk);
      const match = logs.match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/);
      if (match) done(`http://127.0.0.1:${match[1]}`);
    });
    child.stderr.on('data', chunk => { logs += String(chunk); });
    child.on('message', message => {
      if (message && message.type === 'ready' && Number.isInteger(message.port) && message.port > 0) {
        done(`http://127.0.0.1:${message.port}`);
      }
    });
  });
  return {
    address,
    logs: () => logs,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise((resolveExit, reject) => {
        const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Desktop backend did not stop')); }, 5000);
        child.once('exit', () => { clearTimeout(timeout); resolveExit(); });
        child.kill('SIGTERM');
      });
    },
  };
}

test('desktop backend authenticates loopback resources and persists consent and companion data outside its cwd', { timeout: 45000 }, async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'gepetto-desktop-http-'));
  const unrelatedCwd = join(directory, 'unrelated-working-directory');
  const userData = join(directory, 'userData');
  await fs.mkdir(unrelatedCwd);
  await fs.mkdir(userData);
  let backend;
  const capturedLogs = [];
  t.after(async () => {
    if (backend) { await backend.stop(); capturedLogs.push(backend.logs()); }
    await fs.rm(directory, { recursive: true, force: true });
    const logs = capturedLogs.join('\n');
    assert.ok(!logs.includes(sessionToken), 'session authentication is never logged');
    assert.ok(!logs.includes(cloudSecret), 'provider credentials are never logged');
  });
  backend = await startBackend(unrelatedCwd, userData);
  let response = await request(backend.address, '/api/ready');
  assert.equal(response.status, 200);
  assert.equal(response.json().ready, true);

  for (const path of ['/', '/api/ready', '/api/desktop/settings', '/api/companion/profile', '/api/wardrobe', '/api/wardrobe/preview', '/api/wardrobe/equip', '/models/no-model.model3.json']) {
    assert.equal((await request(backend.address, path, { authenticated: false })).status, 401, path);
    assert.equal((await request(backend.address, path, { headers: { 'X-Gepetto-Session': 'wrong-token' } })).status, 401, path);
  }
  for (const headers of [
    { Host: 'attacker.invalid' },
    { Host: '127.0.0.1:1' },
    { Origin: 'https://attacker.invalid' },
    { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ]) {
    assert.equal((await request(backend.address, '/api/ready', { headers })).status, 403, JSON.stringify(headers));
  }
  response = await request(backend.address, '/', { headers: { Origin: backend.address, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(response.status, 200, 'workspace resolves from resource directory despite unrelated cwd');
  assert.match(response.headers['content-type'], /text\/html/);
  assert.match(response.headers['content-security-policy'], /img-src[^;]*blob:/, 'local decoded Live2D textures use blob URLs');

  const initialSettings = (await request(backend.address, '/api/desktop/settings')).json();
  assert.equal(initialSettings.complete, false);
  assert.deepEqual(initialSettings.consent, DEFAULT_CONSENT);
  assert.ok(!JSON.stringify(initialSettings).includes(cloudSecret), 'settings never return configured credentials');

  const consent = { ...DEFAULT_CONSENT, memory: true };
  assert.equal((await request(backend.address, '/study-session.js')).status, 200);
  assert.equal((await request(backend.address, '/wardrobe.js')).status, 200);
  assert.equal((await request(backend.address, '/api/study/records')).status, 403);
  response = await request(backend.address, '/api/desktop/settings', {
    method: 'POST', body: { complete: true, consent: { ...consent, study: true }, companionMode: 'study' },
  });
  assert.equal(response.status, 200);
  const savedSettings = (await request(backend.address, '/api/desktop/settings')).json();
  assert.equal(savedSettings.complete, true);
  assert.equal(savedSettings.companionMode, 'study');
  assert.deepEqual(savedSettings.consent, consent);
  assert.equal((await request(backend.address, '/api/study/records')).status, 403);
  const studyHeaders = { 'X-Companion-Consent': JSON.stringify({ ...consent, study: true }) };
  response = await request(backend.address, '/api/study/records', { headers: studyHeaders });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json().records, []);
  assert.ok(!JSON.stringify(savedSettings).includes(cloudSecret));

  assert.equal((await request(backend.address, '/api/memory')).status, 403, 'saved consent does not replace per-request memory consent');
  for (const [path, body] of [
    ['/api/message', { message: 'Do not contact any cloud provider' }],
    ['/api/transcribe', { audioBase64: 'AAAA' }],
    ['/api/vision/capture', {}],
    ['/api/voice/test', {}],
    ['/api/avatar', { event: 'begin', activity: 'listening' }],
  ]) {
    assert.equal((await request(backend.address, path, { method: 'POST', body })).status, 403, path);
  }

  response = await request(backend.address, '/api/tasks', {
    method: 'POST', body: { title: 'Desktop persistence test', kind: 'project', details: 'Local test data' },
  });
  assert.equal(response.status, 201);
  const task = response.json().task;
  const savedTasks = JSON.parse(await fs.readFile(join(userData, 'data', 'dashboard', 'tasks.json'), 'utf8'));
  assert.ok(savedTasks.some(item => item.id === task.id));

  response = await request(backend.address, '/api/companion/generate', {
    method: 'POST', body: { seed: 'desktop-persistence', userName: 'Local Test', userNativeLanguage: 'English' },
  });
  assert.equal(response.status, 200);
  const profile = response.json();
  response = await request(backend.address, '/api/companion/presentation', {
    method: 'POST', body: { profileId: profile.id, voiceId: 'desktop-local-voice', modelUrl: '/models/Authorized/Authorized.model3.json' },
  });
  assert.equal(response.status, 200);
  const presentation = response.json();
  assert.deepEqual((await request(backend.address, '/api/companion/profile')).json(), profile, 'presentation leaves personality intact');
  assert.equal(JSON.parse(await fs.readFile(join(userData, 'data', 'companion', 'generated-profile.json'), 'utf8')).id, profile.id);
  assert.equal(JSON.parse(await fs.readFile(join(userData, 'data', 'companion', 'presentation.json'), 'utf8'))[profile.id].voiceId, 'desktop-local-voice');

  const memoryHeaders = { 'X-Companion-Consent': JSON.stringify(consent) };
  response = await request(backend.address, '/api/memory', {
    method: 'POST', body: { content: 'Remember local desktop persistence', category: 'projects', source: 'manual' }, headers: memoryHeaders,
  });
  assert.equal(response.status, 201);
  const memory = response.json().memory;
  assert.ok((await fs.readFile(join(userData, 'data', 'ltm', 'memories.jsonl'), 'utf8')).includes(memory.id));
  assert.deepEqual(await fs.readdir(unrelatedCwd), [], 'persistent writes never use the launch working directory');

  await backend.stop();
  capturedLogs.push(backend.logs());
  // Closed backend must no longer accept traffic, and its data must survive.
  await assert.rejects(request(backend.address, '/api/ready'), /ECONNREFUSED|ECONNRESET|socket hang up/);
  backend = await startBackend(unrelatedCwd, userData);
  assert.deepEqual((await request(backend.address, '/api/desktop/settings')).json(), savedSettings);
  assert.equal((await request(backend.address, '/api/study/records')).status, 403, 'study consent is not restored after restart');
  assert.ok((await request(backend.address, '/api/tasks')).json().tasks.some(item => item.id === task.id));
  assert.deepEqual((await request(backend.address, '/api/companion/profile')).json(), profile);
  assert.deepEqual((await request(backend.address, '/api/companion/presentation')).json(), presentation);
  assert.equal((await request(backend.address, '/api/memory')).status, 403, 'restart preserves the request consent boundary');
  assert.ok((await request(backend.address, '/api/memory', { headers: memoryHeaders })).json().memories.some(item => item.id === memory.id));
});
