'use strict';

// Exercises Electron itself with isolated per-user data and an OS-only PATH.
// It never opens the developer's saved memories or uses real cloud credentials.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const harness = String.raw`
const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
app.setPath('userData', process.env.GEPETTO_SMOKE_DATA);
if (process.env.GEPETTO_SMOKE_SECONDARY === '1') { require(process.env.GEPETTO_SMOKE_MAIN); return; }
BrowserWindow.prototype.show = function () {};
dialog.showErrorBox = (_title, message) => { console.error(message); app.exit(1); };
let backendPid;
let completed = false;
const timeout = setTimeout(() => { console.error('Electron smoke timed out'); app.exit(1); }, 30000);
app.on('web-contents-created', (_event, contents) => {
  contents.once('did-finish-load', async () => {
    try {
      const settings = contents.getLastWebPreferences();
      assert.equal(settings.contextIsolation, true);
      assert.equal(settings.sandbox, true);
      assert.equal(settings.nodeIntegration, false);
      await contents.executeJavaScript('(async () => {const deadline=Date.now()+5000; while(document.getElementById("desktop-setup-open").hidden) {if(Date.now()>deadline) throw new Error("Desktop setup did not initialize"); await new Promise(r=>setTimeout(r,20));} await window.CompanionDesktop.pending();})()');
      const before = await contents.executeJavaScript('(async () => ({node:typeof require,process:typeof process,api:typeof window.gepettoDesktop?.getState,canvas:!!document.querySelector("canvas"),settings:await (await fetch("/api/desktop/settings")).json(),state:await window.gepettoDesktop.getState()}))()');
      assert.equal(before.node, 'undefined');
      assert.equal(before.process, 'undefined');
      assert.equal(before.api, 'function');
      assert.equal(before.canvas, true);
      const studio = await contents.executeJavaScript('({script:typeof window.CompanionAppearanceStudio,library:!!document.getElementById("studio-models"),use:!!document.getElementById("studio-use"),runtime:!!document.getElementById("runtime-badge"),advanced:document.getElementById("avatar-model-url").closest("details").classList.contains("appearance-advanced")})');
      assert.deepEqual(studio, {script:'function',library:true,use:true,runtime:true,advanced:true});
      const framing = await contents.executeJavaScript('({script:typeof window.CompanionCharacterFraming,zoom:!!document.getElementById("framing-zoom"),reset:!!document.getElementById("framing-reset")})');
      assert.deepEqual(framing, {script:'function',zoom:true,reset:true});
      assert.equal(before.state.internalDevelopment, true);
      const unauthenticated = await fetch(contents.getURL() + '/api/ready');
      assert.equal(unauthenticated.status, 401);
      const phase = process.env.GEPETTO_SMOKE_PHASE;
      if (phase === '1') {
        assert.equal(before.settings.complete, false);
        assert.deepEqual(before.settings.consent, {microphone:false,camera:false,screen:false,memory:false,localFirst:true,study:false});
        const saved = await contents.executeJavaScript('(async () => {document.getElementById("setup-companion-mode").value="study";document.getElementById("setup-memory").checked=true;document.getElementById("setup-finish").click();const deadline=Date.now()+5000;while(document.getElementById("desktop-setup").open){if(Date.now()>deadline)throw new Error(document.getElementById("desktop-save-status").textContent);await new Promise(r=>setTimeout(r,20));}await window.CompanionDesktop.pending();const response=await fetch("/api/desktop/settings"); const memory=await fetch("/api/memory",{method:"POST",headers:{"Content-Type":"application/json","X-Companion-Consent":JSON.stringify({memory:true,localFirst:true})},body:JSON.stringify({content:"Desktop smoke persistence",category:"projects",source:"manual",confidence:0.8})}); const blocked=await fetch("/api/message",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({message:"Do not call cloud"})}); return {saved:response.status,memory:memory.status,blocked:blocked.status}})()');
        assert.deepEqual(saved, {saved:200,memory:201,blocked:403});
        const credentialSave = await contents.executeJavaScript('window.gepettoDesktop.saveCredentials({openai:"gepetto-smoke-dummy-not-real"})');
        assert.equal(credentialSave.restartRequired, false);
        assert.equal(credentialSave.credentials.openai, true);
        const encrypted = fs.readFileSync(require('node:path').join(process.env.GEPETTO_SMOKE_DATA, 'credentials.enc'));
        assert.equal(encrypted.includes(Buffer.from('gepetto-smoke-dummy-not-real')), false);
        await new Promise((resolve, reject) => {
          const child = require('node:child_process').spawn(process.execPath, [process.argv[1]], {
            env: {...process.env, GEPETTO_SMOKE_SECONDARY:'1'}, windowsHide:true, stdio:'ignore',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? resolve() : reject(new Error('Second instance did not close cleanly')));
        });
      } else {
        assert.equal(before.settings.complete, true);
        assert.equal(before.settings.companionMode, 'study');
        assert.equal(before.settings.consent.memory, true);
        assert.equal(before.state.credentials.openai, true);
        const memory = await contents.executeJavaScript('fetch("/api/memory",{headers:{"X-Companion-Consent":JSON.stringify({memory:true,localFirst:true})}}).then(r=>r.json())');
        assert.equal(memory.memories.some(entry => entry.content === 'Desktop smoke persistence'), true);
      }
      const metrics = app.getAppMetrics();
      const service = metrics.find(item => item.name === 'Gepetto local companion backend' || item.serviceName === 'Gepetto local companion backend');
      assert.ok(service, 'Owned backend utility process is present');
      assert.equal(metrics.filter(item => item.name === 'Gepetto local companion backend' || item.serviceName === 'Gepetto local companion backend').length, 1);
      backendPid = service.pid;
      completed = true;
      console.log(JSON.stringify({phase,security:true,authenticatedWorkspace:true,persistence:true,backendPid,osOnlyPath:true}));
      app.quit();
    } catch (error) { console.error(error.stack); app.exit(1); }
  });
});
app.on('will-quit', () => {
  clearTimeout(timeout);
  assert.equal(completed, true);
  let running = false;
  try { process.kill(backendPid, 0); running = true; } catch {}
  assert.equal(running, false, 'Owned backend terminates before application exits');
  assert.equal(fs.existsSync(process.env.GEPETTO_SMOKE_DATA), true);
});
require(process.env.GEPETTO_SMOKE_MAIN);
`;

async function main() {
  const root = path.resolve(__dirname, '..');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-desktop-smoke-'));
  const application = path.join(directory, 'application');
  for (const relative of ['source/web/public/appearance-studio.js', 'source/web/public/character-framing.js', 'desktop/appearance-runtime.cjs']) {
    if (!(await fs.stat(path.join(root, '.desktop-stage', relative))).isFile()) throw new Error('Appearance Studio is absent from the desktop stage.');
  }
  await fs.cp(path.join(root, '.desktop-stage'), application, { recursive: true });
  const entry = path.join(application, 'harness.cjs');
  const data = path.join(directory, 'user-data');
  await fs.mkdir(data);
  await fs.writeFile(entry, harness);
  try {
    for (const phase of ['1', '2']) {
      const env = { ...process.env, GEPETTO_SMOKE_MAIN: path.join(application, 'desktop', 'main.cjs'), GEPETTO_SMOKE_DATA: data, GEPETTO_SMOKE_PHASE: phase };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.NODE_OPTIONS;
      env.PATH = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
      await new Promise((resolve, reject) => {
        const child = spawn(require('electron'), [entry], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.on('data', value => process.stdout.write(value));
        child.stderr.on('data', value => process.stderr.write(value));
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Electron smoke phase ${phase} failed (${code}).`)));
      });
    }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
