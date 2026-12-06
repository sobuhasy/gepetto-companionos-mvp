'use strict';

const { app, BrowserWindow, dialog, ipcMain, safeStorage, session, utilityProcess } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { isCompanionURL, mediaAllowed } = require('./security.cjs');
const { migrateLegacyData } = require('./migration.cjs');
const { inspectRuntimeDirectory, AssetDirectoryRequests } = require('./appearance-runtime.cjs');

const PRODUCT_NAME = 'Gepetto CompanionOS — Internal Development';
app.setName('Gepetto CompanionOS Internal Development');
let window;
let backend;
let origin;
let sessionToken;
let quitting = false;
let exited = false;
let consent = {};
let hostSettings = {};
let credentials = {};
let credentialWarning;
const credentialReplies = new Map();
let runtimeDiagnostic;
let runtimeRestartRequired = false;
let directoryChanges = Promise.resolve();
const directoryRequests = new AssetDirectoryRequests(message => {
  if (!backend || exited) return false;
  backend.postMessage(message);
  return true;
});

const dataFile = name => path.join(app.getPath('userData'), name);
const credentialState = () => ({ openai: Boolean(credentials.openai), typecast: Boolean(credentials.typecast) });

async function atomicWrite(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, content, { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

async function loadPrivateSettings() {
  try { hostSettings = JSON.parse(await fs.readFile(dataFile('desktop-host.json'), 'utf8')); } catch { hostSettings = {}; }
  try {
    const encrypted = await fs.readFile(dataFile('credentials.enc'));
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Encryption unavailable.');
    const parsed = JSON.parse(safeStorage.decryptString(encrypted));
    credentials = {};
    for (const key of ['openai', 'typecast']) if (typeof parsed[key] === 'string') credentials[key] = parsed[key];
  } catch (error) {
    credentials = {};
    if (error.code !== 'ENOENT') credentialWarning = 'Saved cloud credentials could not be unlocked. Re-enter them in desktop setup; your local memories are safe.';
  }
}

function requireTrustedSender(event) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
      !isCompanionURL(event.senderFrame.url, origin)) throw new Error('This desktop action is unavailable.');
}

function registerIPC() {
  const handle = (channel, action) => ipcMain.handle(channel, async (event, ...args) => {
    requireTrustedSender(event);
    try { return await action(...args); } catch { throw new Error('The desktop change could not be saved. Check the folder and try again.'); }
  });
  handle('desktop:state', async () => ({
    internalDevelopment: true,
    userDataDirectory: app.getPath('userData'),
    modelDirectory: hostSettings.modelDirectory || null,
    runtimeDirectory: hostSettings.runtimeDirectory || null,
    credentials: credentialState(),
    secureStorageAvailable: safeStorage.isEncryptionAvailable(),
    warning: credentialWarning || null,
    runtime: runtimeDiagnostic || (runtimeRestartRequired
      ? { status: 'restart-required', message: 'Runtime folder saved for the next launch. Close and reopen Gepetto to use it. The current runtime stays active; no running SDK files were changed. File readiness is not proof of rendering.' }
      : await inspectRuntimeDirectory(hostSettings.runtimeDirectory)),
  }));
  handle('desktop:credentials', async input => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage unavailable.');
    if (!input || typeof input !== 'object') throw new Error('Invalid credentials.');
    const updated = { ...credentials };
    for (const key of ['openai', 'typecast']) {
      if (!(key in input)) continue;
      if (typeof input[key] !== 'string' || input[key].length > 4096 || /[\r\n\0]/.test(input[key])) throw new Error('Invalid credential.');
      if (input[key].trim()) updated[key] = input[key].trim(); else delete updated[key];
    }
    await atomicWrite(dataFile('credentials.enc'), safeStorage.encryptString(JSON.stringify(updated)));
    credentials = updated;
    credentialWarning = undefined;
    const applied = backend && !exited ? await new Promise(resolve => {
      const requestId = randomBytes(16).toString('hex');
      const timer = setTimeout(() => { credentialReplies.delete(requestId); resolve(false); }, 5000);
      credentialReplies.set(requestId, value => { clearTimeout(timer); credentialReplies.delete(requestId); resolve(value); });
      backend.postMessage({ type: 'credentials', requestId, credentials: { openai: credentials.openai || '', typecast: credentials.typecast || '' } });
    }) : false;
    return { credentials: credentialState(), restartRequired: !applied };
  });
  async function chooseDirectory(kind) {
    const choice = await dialog.showOpenDialog(window, {
      title: kind === 'model' ? 'Choose your authorized local Live2D model folder' : 'Choose your locally installed Live2D runtime folder',
      buttonLabel: 'Use this folder', properties: ['openDirectory'],
    });
    if (choice.canceled || !choice.filePaths[0]) return { canceled: true };
    const operation = directoryChanges.catch(() => {}).then(async () => {
      if (kind === 'runtime') {
        const runtime = await inspectRuntimeDirectory(choice.filePaths[0]);
        if (runtime.status !== 'ready') {
          runtimeDiagnostic = runtime;
          return { canceled: false, applied: false, restartRequired: false, runtime };
        }
      }
      const directory = await fs.realpath(choice.filePaths[0]);
      if (!(await fs.stat(directory)).isDirectory()) throw new Error('Choose a folder.');
      const key = kind === 'model' ? 'modelDirectory' : 'runtimeDirectory';
      const updated = { ...hostSettings, [key]: directory };
      await atomicWrite(dataFile('desktop-host.json'), JSON.stringify(updated));
      hostSettings = updated;
      if (kind === 'runtime') {
        runtimeDiagnostic = undefined;
        runtimeRestartRequired = true;
        // Keep Core, Framework, companions and shaders on the same runtime for
        // this window. The configured root is applied by the next normal launch.
        return { canceled: false, path: directory, applied: false, restartRequired: true,
          runtime: { status: 'restart-required', message: 'Runtime folder saved for the next launch. Close and reopen Gepetto to use it. The current runtime stays active; no running SDK files were changed. File readiness is not proof of rendering.' } };
      }
      const applied = await directoryRequests.request(kind, directory);
      return { canceled: false, path: directory, applied, restartRequired: !applied };
    });
    directoryChanges = operation;
    return operation;
  }
  handle('desktop:models', () => chooseDirectory('model'));
  handle('desktop:runtime', () => chooseDirectory('runtime'));
  handle('desktop:migrate', async () => {
    const choice = await dialog.showOpenDialog(window, {
      title: 'Import existing CompanionOS data (original files are kept)',
      buttonLabel: 'Import missing local data', properties: ['openDirectory'],
    });
    if (choice.canceled || !choice.filePaths[0]) return { canceled: true };
    const result = await migrateLegacyData(choice.filePaths[0], app.getPath('userData'));
    backend?.postMessage({ type: 'reloadData' });
    return { canceled: false, ...result };
  });
}

function configureSession(desktopSession) {
  desktopSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const trusted = contents === window?.webContents && isCompanionURL(details.requestingUrl || contents.getURL(), origin);
    callback(trusted && mediaAllowed(permission, details, consent));
  });
  desktopSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => (
    contents === window?.webContents && isCompanionURL(requestingOrigin, origin) && mediaAllowed(permission, details, consent)
  ));
  desktopSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  desktopSession.on('will-download', event => event.preventDefault());
  desktopSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isCompanionURL(details.url, origin) });
  });
  desktopSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const name of Object.keys(headers)) if (name.toLowerCase() === 'x-gepetto-session') delete headers[name];
    if (details.webContentsId === window?.webContents.id && isCompanionURL(details.url, origin)) headers['X-Gepetto-Session'] = sessionToken;
    callback({ requestHeaders: headers });
  });
}

function checkReadiness(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(`${url}/api/ready`, { headers: { 'X-Gepetto-Session': sessionToken }, timeout: 3000 }, response => {
      response.resume();
      response.once('end', () => response.statusCode === 200 ? resolve() : reject(new Error('Backend readiness failed.')));
    });
    request.once('timeout', () => request.destroy(new Error('Backend readiness timed out.')));
    request.once('error', reject);
  });
}

async function startBackend() {
  const resources = app.getAppPath();
  sessionToken = randomBytes(32).toString('hex');
  // Explicit allowlist keeps development credentials, node hooks, proxies and tool settings out.
  const environment = {};
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATH', 'LANG']) {
    if (process.env[key]) environment[key] = process.env[key];
  }
  Object.assign(environment, {
    GEPETTO_DESKTOP: '1', GEPETTO_DATA_DIR: app.getPath('userData'), GEPETTO_RESOURCE_DIR: resources,
    GEPETTO_SESSION_TOKEN: sessionToken, GEPETTO_HOST_PID: String(process.pid), PORT: '0', ROBOT_BODY_BACKEND: 'native',
    OPENAI_API_KEY: credentials.openai || '', TYPECAST_API_KEY: credentials.typecast || '',
    LIVE2D_MODELS_DIR: hostSettings.modelDirectory || path.join(app.getPath('userData'), 'data', 'live2d', 'models'),
    GEPETTO_LIVE2D_RUNTIME_DIR: hostSettings.runtimeDirectory || path.join(app.getPath('userData'), 'live2d-runtime'),
  });
  backend = utilityProcess.fork(path.join(resources, 'backend.cjs'), [], {
    env: environment, cwd: app.getPath('userData'), stdio: 'ignore', serviceName: 'Gepetto local companion backend',
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The local companion service did not start in time.')), 20000);
    backend.on('message', message => {
      directoryRequests.acknowledge(message);
      if (message?.type === 'credentialsApplied') credentialReplies.get(message.requestId)?.(message.applied === true);
      if (message?.type === 'consent') consent = message.consent || {};
      if (message?.type !== 'ready' || !Number.isInteger(message.port) || message.port < 1 || message.port > 65535) return;
      origin = `http://127.0.0.1:${message.port}`;
      if (message.consent) consent = message.consent;
      checkReadiness(origin).then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); });
    });
    backend.once('exit', () => {
      exited = true;
      directoryRequests.cancelAll();
      for (const reply of credentialReplies.values()) reply(false);
      clearTimeout(timer);
      reject(new Error('The local companion service could not start.'));
      if (window && !quitting) {
        dialog.showErrorBox(PRODUCT_NAME, 'The local companion service stopped. Close and reopen Gepetto. Your saved memories and settings are safe.');
        app.quit();
      }
    });
  });
}

async function stopBackend() {
  if (!backend || exited) return;
  const child = backend;
  await new Promise(resolve => {
    const timer = setTimeout(() => { child.kill(); resolve(); }, 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.postMessage({ type: 'shutdown' });
  });
}

async function launch() {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await loadPrivateSettings();
  await startBackend();
  registerIPC();
  const desktopSession = session.fromPartition('gepetto-desktop');
  configureSession(desktopSession);
  window = new BrowserWindow({
    title: PRODUCT_NAME, width: 1400, height: 930, minWidth: 800, minHeight: 640, backgroundColor: '#11131b', show: false,
    webPreferences: { session: desktopSession, preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false, devTools: !app.isPackaged },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!isCompanionURL(url, origin)) event.preventDefault(); });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('page-title-updated', event => event.preventDefault());
  window.webContents.on('render-process-gone', () => {
    if (!quitting) { dialog.showErrorBox(PRODUCT_NAME, 'The companion workspace closed unexpectedly. Reopen Gepetto to continue. Saved data is kept.'); app.quit(); }
  });
  window.once('ready-to-show', () => window.show());
  await window.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    stopBackend().finally(() => app.quit());
  });
  app.whenReady().then(launch).catch(() => {
    dialog.showErrorBox(PRODUCT_NAME, 'Gepetto could not start its local companion workspace. Close any old development copy and reopen the app. If the problem continues, reinstall this internal build. Your per-user data is kept.');
    app.quit();
  });
}
