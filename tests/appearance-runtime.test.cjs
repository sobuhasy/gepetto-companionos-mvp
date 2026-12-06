'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { inspectRuntimeDirectory, AssetDirectoryRequests } = require('../desktop/appearance-runtime.cjs');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-appearance-runtime-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'prepared');
  async function write(relative, content) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
  const core = '/* Synthetic fixture, not proprietary SDK code. */ const companion = "fixture.wasm";';
  const framework = '/* Synthetic fixture. */ const shaderNames = ["fixture.vert", "fixture.frag"];';
  const digest = value => createHash('sha256').update(value).digest('hex');
  const manifest = { schemaVersion: 1, source: 'https://www.live2d.com/en/sdk/download/web/', coreSha256: digest(core), frameworkSha256: digest(framework), externalShaders: true, licenseNotices: 'licenses/',
    runtimeFiles: ['live2dcubismcore.min.js', 'fixture.wasm'], shaderFiles: ['shaders/fixture.vert', 'shaders/fixture.frag'] };
  await write('live2dcubismcore.min.js', core);
  await write('cubism-framework.js', framework);
  await write('fixture.wasm', 'Synthetic companion');
  await write('installation.json', JSON.stringify(manifest));
  for (const group of ['SDK', 'Core', 'Framework']) await write(`licenses/${group}/LICENSE.md`, `Synthetic ${group} license fixture`);
  await write('shaders/fixture.vert', 'Synthetic vertex shader');
  await write('shaders/fixture.frag', 'Synthetic fragment shader');
  return { directory, root, write, manifest };
}

test('prepared runtime readiness verifies metadata, hashes, notices and declared files without claiming rendering', async t => {
  const { root } = await fixture(t);
  const status = await inspectRuntimeDirectory(root);
  assert.equal(status.status, 'ready');
  assert.match(status.message, /not proof of rendering/);
  assert.match(status.message, /Declared runtime and shader files are present/);
  assert.match(status.message, /not proof of every dependency or compatibility/);
});

test('legacy runtime accepts unused Emscripten wasm filenames and embedded bytes without inventing dependencies', async t => {
  const { root, write, manifest } = await fixture(t);
  const core = '/* Synthetic Emscripten fixture. */ const unused = "_em_module.wasm"; const embedded = "data:application/wasm;base64,AGFzbQ=="; const bytes = new Uint8Array([0,97,115,109]);';
  const framework = '/* Synthetic unused shader literals. */ const unused = ["not-a-dependency.vert", "not-a-dependency.frag"];';
  await write('live2dcubismcore.min.js', core);
  await write('cubism-framework.js', framework);
  const legacy = { ...manifest, coreSha256: createHash('sha256').update(core).digest('hex'), frameworkSha256: createHash('sha256').update(framework).digest('hex') };
  delete legacy.runtimeFiles;
  delete legacy.shaderFiles;
  await write('installation.json', JSON.stringify(legacy));
  await fs.rm(path.join(root, 'fixture.wasm'));
  const status = await inspectRuntimeDirectory(root);
  assert.equal(status.status, 'ready');
  assert.match(status.message, /Legacy installation metadata does not inventory every Core companion or shader/);
  assert.match(status.message, /not proof of rendering/);
});

test('runtime setup distinguishes absent selection, invalid folder and extracted SDK with a literal PowerShell command', async t => {
  const { directory, root } = await fixture(t);
  assert.equal((await inspectRuntimeDirectory()).status, 'setup-needed');
  assert.equal((await inspectRuntimeDirectory(path.join(directory, 'missing'))).status, 'invalid-folder');
  assert.equal((await inspectRuntimeDirectory(path.join(root, 'installation.json'))).status, 'invalid-folder');
  const sdk = path.join(directory, "SDK's $(literal) `text`");
  await fs.mkdir(path.join(sdk, 'Core'), { recursive: true });
  await fs.mkdir(path.join(sdk, 'Framework', 'src'), { recursive: true });
  await fs.writeFile(path.join(sdk, 'Core', 'live2dcubismcore.min.js'), 'Synthetic raw Core');
  await fs.writeFile(path.join(sdk, 'Framework', 'src', 'live2dcubismframework.ts'), 'Synthetic raw Framework');
  const status = await inspectRuntimeDirectory(sdk);
  assert.equal(status.status, 'setup-needed');
  assert.match(status.message, /After reviewing and accepting/);
  assert.equal(status.setupCommand, `npm run setup:live2d -- --sdk '${(await fs.realpath(sdk)).replace(/'/g, "''")}' --accept-sdk-license`);
  assert.equal((await inspectRuntimeDirectory(root)).status, 'ready', 'inspection never overwrites an existing runtime');
  assert.deepEqual((await fs.readdir(sdk)).sort(), ['Core', 'Framework'], 'inspection never installs a runtime');
});

test('runtime refuses missing/changed scripts, unrecognized metadata and oversized metadata', async t => {
  const { root, write, manifest } = await fixture(t);
  await write('cubism-framework.js', 'Changed script');
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
  await write('installation.json', JSON.stringify({ ...manifest, schemaVersion: 2 }));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
  await write('installation.json', ' '.repeat(33 * 1024));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
  await fs.rm(path.join(root, 'installation.json'));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
});

test('every SDK/Core/Framework notice group and explicitly declared runtime companion is required', async t => {
  const { root, write } = await fixture(t);
  for (const group of ['SDK', 'Core', 'Framework']) {
    await fs.rm(path.join(root, 'licenses', group, 'LICENSE.md'));
    assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder', group);
    await write(`licenses/${group}/LICENSE.md`, 'Synthetic license');
  }
  await fs.rm(path.join(root, 'fixture.wasm'));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
});

test('runtime accepts license filenames without extensions and bounds notice traversal', async t => {
  const { root, write } = await fixture(t);
  await fs.rename(path.join(root, 'licenses', 'SDK', 'LICENSE.md'), path.join(root, 'licenses', 'SDK', 'LICENSE'));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'ready');
  await Promise.all(Array.from({ length: 513 }, (_, index) => write(`licenses/SDK/notice-${index}.txt`, 'Synthetic notice')));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
});

test('required external shaders cannot be replaced by unrelated shader files', async t => {
  const { root, write, manifest } = await fixture(t);
  await fs.rm(path.join(root, 'shaders', 'fixture.frag'));
  await write('shaders/unrelated.frag', 'A different synthetic shader');
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
  await write('installation.json', JSON.stringify({ ...manifest, externalShaders: false, shaderFiles: [] }));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'ready', 'older releases can embed shaders');
});

test('optional inventories reject malformed, oversized, absolute and traversing paths', async t => {
  const { root, write, manifest } = await fixture(t);
  for (const inventory of [null, {}, 'fixture.wasm', ['live2dcubismcore.min.js', 'live2dcubismcore.min.js'],
    ['live2dcubismcore.min.js', '../outside.wasm'], ['live2dcubismcore.min.js', '/outside.wasm'],
    ['live2dcubismcore.min.js', 'C:/outside.wasm'], ['live2dcubismcore.min.js', 'nested\\outside.wasm'],
    ['live2dcubismcore.min.js', 7], Array.from({ length: 513 }, (_, index) => `part-${index}.wasm`)]) {
    await write('installation.json', JSON.stringify({ ...manifest, runtimeFiles: inventory }));
    assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
  }
  for (const inventory of [null, ['../outside.frag'], ['shaders/../fixture.frag'], ['shaders//fixture.frag'], [], ['shaders/missing.frag']]) {
    await write('installation.json', JSON.stringify({ ...manifest, shaderFiles: inventory }));
    assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
  }
});

test('declared companion inventories reject a parent junction escaping the runtime root', async t => {
  const { root, directory, write, manifest } = await fixture(t);
  const outside = path.join(directory, 'outside-companions');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'outside.wasm'), 'Synthetic outside companion');
  await fs.symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await write('installation.json', JSON.stringify({ ...manifest, runtimeFiles: [...manifest.runtimeFiles, 'linked/outside.wasm'] }));
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
});

test('runtime inspection rejects notices that escape the authorized root through a junction', async t => {
  const { root, directory } = await fixture(t);
  const outside = path.join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'LICENSE.md'), 'Synthetic outside notice');
  await fs.rm(path.join(root, 'licenses', 'SDK'), { recursive: true });
  await fs.symlink(outside, path.join(root, 'licenses', 'SDK'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await inspectRuntimeDirectory(root)).status, 'invalid-folder');
});

test('directory changes resolve only after the backend acknowledges matching request ID and kind', async () => {
  let sent;
  const requests = new AssetDirectoryRequests(message => { sent = message; }, 1000);
  let resolved = false;
  const result = requests.request('model', 'synthetic-selected-root').then(value => { resolved = true; return value; });
  assert.equal(sent.type, 'modelDirectory');
  assert.equal(sent.path, 'synthetic-selected-root');
  assert.match(sent.requestId, /^[a-f0-9]{32}$/);
  requests.acknowledge({ type: 'assetDirectoryApplied', requestId: 'other', kind: 'model', applied: true });
  requests.acknowledge({ type: 'assetDirectoryApplied', requestId: sent.requestId, kind: 'runtime', applied: true });
  await Promise.resolve();
  assert.equal(resolved, false);
  requests.acknowledge({ type: 'assetDirectoryApplied', requestId: sent.requestId, kind: 'model', applied: true });
  assert.equal(await result, true);
  assert.equal(requests.pending.size, 0);
});

test('directory changes fail closed on timeout, explicit rejection, send failure or backend exit', async () => {
  const requests = new AssetDirectoryRequests(() => {}, 10);
  assert.equal(await requests.request('runtime', 'synthetic-root'), false);
  assert.equal(requests.pending.size, 0);
  let sent;
  const rejected = new AssetDirectoryRequests(message => { sent = message; });
  const rejection = rejected.request('runtime', 'synthetic-root');
  assert.equal(sent.type, 'runtimeDirectory');
  rejected.acknowledge({ type: 'assetDirectoryApplied', requestId: sent.requestId, kind: 'runtime', applied: false });
  assert.equal(await rejection, false);
  assert.equal(await new AssetDirectoryRequests(() => false).request('model', 'synthetic-root'), false);
  assert.equal(await new AssetDirectoryRequests(() => { throw new Error('Backend unavailable'); }).request('model', 'synthetic-root'), false);
  const exiting = new AssetDirectoryRequests(() => {});
  const first = exiting.request('model', 'synthetic-root');
  const second = exiting.request('runtime', 'synthetic-root');
  exiting.cancelAll();
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.equal(exiting.pending.size, 0);
});

test('desktop saves a prepared runtime for next launch without replacing the active backend root', async t => {
  const { directory, root } = await fixture(t);
  const userData = path.join(directory, 'synthetic-user-data');
  await fs.mkdir(userData);
  const handlers = new Map(), messages = [];
  const mainFrame = { url: 'http://127.0.0.1:49152/' };
  const testWindow = { webContents: { mainFrame } };
  const app = {
    setName() {}, on() {}, requestSingleInstanceLock: () => true,
    getPath: name => { assert.equal(name, 'userData'); return userData; },
    // Register the real host handlers without launching Electron or reading
    // settings. Only the explicit picker below touches synthetic fixture files.
    whenReady: () => ({ then: () => ({ catch() {} }) }),
  };
  const electron = {
    app, ipcMain: { handle: (name, action) => handlers.set(name, action) },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [root] }) },
    safeStorage: { isEncryptionAvailable: () => true },
  };
  const main = path.resolve(__dirname, '../desktop/main.cjs');
  const localRequire = createRequire(main);
  const context = vm.createContext({
    require: name => name === 'electron' ? electron : localRequire(name),
    setTimeout, clearTimeout, console,
    testWindow, testBackend: { postMessage: message => messages.push(message) },
  });
  vm.runInContext(await fs.readFile(main, 'utf8'), context, { filename: main });
  vm.runInContext("window = testWindow; backend = testBackend; origin = 'http://127.0.0.1:49152'; registerIPC();", context);
  const event = { sender: testWindow.webContents, senderFrame: mainFrame };
  const result = await handlers.get('desktop:runtime')(event);
  assert.equal(result.applied, false);
  assert.equal(result.restartRequired, true);
  assert.equal(result.runtime.status, 'restart-required');
  assert.match(result.runtime.message, /current runtime stays active/);
  assert.deepEqual(messages, [], 'running backend receives no runtime-root replacement');
  const stored = JSON.parse(await fs.readFile(path.join(userData, 'desktop-host.json'), 'utf8'));
  assert.equal(stored.runtimeDirectory, await fs.realpath(root));
  const state = await handlers.get('desktop:state')(event);
  assert.equal(state.runtimeDirectory, stored.runtimeDirectory);
  assert.equal(state.runtime.status, 'restart-required');
});
