'use strict';

// Real Electron/UI/backend exercise with synthetic files and a mocked model
// loader. This cannot establish Live2D rendering, rig compatibility or licensing.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const harness = String.raw`
const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
app.setPath('userData', process.env.GEPETTO_WARDROBE_DATA);
BrowserWindow.prototype.show = function () {};
dialog.showErrorBox = (_title, message) => { console.error(message); app.exit(1); };
let completed = false;
let backendPid;
const timeout = setTimeout(() => { console.error('Synthetic wardrobe smoke timed out'); app.exit(1); }, 30000);
app.on('web-contents-created', (_event, contents) => {
  contents.setBackgroundThrottling(false);
  contents.once('did-finish-load', async () => {
    try {
      await contents.executeJavaScript('(async () => {const deadline=Date.now()+7000;while(document.getElementById("desktop-setup-open").hidden || !document.getElementById("chat-log").children.length || !document.getElementById("avatar-voice-id").value){if(Date.now()>deadline)throw new Error("Companion bootstrap did not complete");await new Promise(r=>setTimeout(r,20));}await window.CompanionDesktop.pending();window.__wardrobeLoads=[];nativeRenderer.loadModel=async function(url){window.__wardrobeLoads.push(url);return true;};renderedPresentation=null;await loadPresentation();})()');
      const before = await contents.executeJavaScript('({profile:JSON.stringify(companionProfile),mode:activeMode,voice:document.getElementById("avatar-voice-id").value,chat:document.getElementById("chat-log").innerHTML})');
      assert.equal(before.mode, 'study');
      assert.equal(before.voice, 'wardrobe-smoke-voice');
      const phase = process.env.GEPETTO_WARDROBE_PHASE;
      const result = await contents.executeJavaScript('(async () => {const wait=async(test)=>{const deadline=Date.now()+5000;while(!test()){if(Date.now()>deadline)throw new Error(document.getElementById("wardrobe-status").textContent||"Wardrobe UI timed out");await new Promise(r=>setTimeout(r,20));}};const action=(name,id)=>document.querySelector("[data-wardrobe-action="+name+"][data-variant-id="+id+"]");document.getElementById("wardrobe-open").click();await wait(()=>action("preview","day")&&!action("preview","day").disabled);const catalog=await (await fetch("/api/wardrobe?companionMode=study")).json();return {catalog,dayEnabled:!action("preview","day").disabled,eveningEnabled:!action("preview","evening").disabled,attribution:document.getElementById("wardrobe-items").textContent,loads:window.__wardrobeLoads.slice()};})()');
      assert.equal(result.catalog.items.length, 2);
      assert.equal(result.dayEnabled, true);
      assert.match(result.attribution, /Synthetic Fixture Artist/);
      assert.match(result.attribution, /Synthetic Test License/);
      if (phase === '1') {
        assert.equal(result.catalog.equippedId, null);
        assert.equal(result.eveningEnabled, true);
        await contents.executeJavaScript('(async () => {const wait=async(test)=>{const deadline=Date.now()+5000;while(!test()){if(Date.now()>deadline)throw new Error(document.getElementById("wardrobe-status").textContent||"Wardrobe UI timed out");await new Promise(r=>setTimeout(r,20));}};const action=(name,id)=>document.querySelector("[data-wardrobe-action="+name+"][data-variant-id="+id+"]");action("preview","day").click();await wait(()=>action("equip","day")&&!action("equip","day").disabled);document.getElementById("wardrobe-close").click();await wait(()=>!document.getElementById("wardrobe-panel").open&&window.__wardrobeLoads.at(-1)==="/models/base/base.model3.json");})()');
        assert.equal(fs.existsSync(path.join(process.env.GEPETTO_WARDROBE_DATA, 'data', 'companion', 'outfits.json')), false, 'Preview must not persist an outfit');
        await contents.executeJavaScript('(async () => {const wait=async(test)=>{const deadline=Date.now()+5000;while(!test()){if(Date.now()>deadline)throw new Error(document.getElementById("wardrobe-status").textContent||"Wardrobe UI timed out");await new Promise(r=>setTimeout(r,20));}};const action=(name,id)=>document.querySelector("[data-wardrobe-action="+name+"][data-variant-id="+id+"]");document.getElementById("wardrobe-open").click();await wait(()=>action("preview","evening")&&!action("preview","evening").disabled);action("preview","evening").click();await wait(()=>action("equip","evening")&&!action("equip","evening").disabled);action("equip","evening").click();await wait(()=>document.getElementById("wardrobe-current").textContent.includes("Evening"));})()');
        const saved = JSON.parse(fs.readFileSync(path.join(process.env.GEPETTO_WARDROBE_DATA, 'data', 'companion', 'outfits.json'), 'utf8'));
        assert.equal(saved[process.env.GEPETTO_WARDROBE_PROFILE].variantId, 'evening');
      } else if (phase === '2') {
        assert.equal(result.catalog.equippedId, 'evening');
        assert.equal(result.eveningEnabled, true);
        assert.equal(result.loads.at(-1), '/models/evening/evening.model3.json');
        // Explicitly remove only this disposable test fixture for recovery on restart.
        fs.unlinkSync(path.join(process.env.GEPETTO_WARDROBE_MODELS, 'evening', 'evening.moc3'));
      } else {
        assert.equal(result.catalog.equippedId, null);
        assert.equal(result.eveningEnabled, false);
        assert.match(result.catalog.notice, /unavailable/i);
        assert.equal(result.loads.at(-1), '/models/base/base.model3.json');
      }
      const after = await contents.executeJavaScript('({profile:JSON.stringify(companionProfile),mode:activeMode,voice:document.getElementById("avatar-voice-id").value,chat:document.getElementById("chat-log").innerHTML})');
      assert.deepEqual(after, before, 'Wardrobe preserves identity, mode, voice and conversation DOM');
      const base = JSON.parse(fs.readFileSync(path.join(process.env.GEPETTO_WARDROBE_DATA, 'data', 'companion', 'presentation.json'), 'utf8'));
      assert.equal(base[process.env.GEPETTO_WARDROBE_PROFILE].modelUrl, '/models/base/base.model3.json');
      if (phase === '1' && process.env.GEPETTO_WARDROBE_SCREENSHOT) {
        assert.equal(await contents.executeJavaScript('document.getElementById("wardrobe-panel").open'), true, 'Equipped wardrobe remains visible');
        await contents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const picture = await contents.capturePage();
        if (!picture.isEmpty()) {
          fs.mkdirSync(path.dirname(process.env.GEPETTO_WARDROBE_SCREENSHOT), { recursive: true });
          fs.writeFileSync(process.env.GEPETTO_WARDROBE_SCREENSHOT, picture.toPNG());
        }
      }
      const service = app.getAppMetrics().find(item => item.name === 'Gepetto local companion backend' || item.serviceName === 'Gepetto local companion backend');
      assert.ok(service);
      backendPid = service.pid;
      completed = true;
      console.log(JSON.stringify({phase,syntheticFixtures:true,mockedModelLoader:true,realLive2DRendering:false,uiPreviewEquipCancel:true,persistenceAndRecovery:true,identityVoiceChatModePreserved:true}));
      app.quit();
    } catch (error) { console.error(error.stack); app.exit(1); }
  });
});
app.on('will-quit', () => {
  clearTimeout(timeout);
  assert.equal(completed, true);
  let running = false;
  try { process.kill(backendPid, 0); running = true; } catch {}
  assert.equal(running, false, 'Owned backend terminates before app exit');
});
require(process.env.GEPETTO_WARDROBE_MAIN);
`;

async function main() {
  const root = path.resolve(__dirname, '..');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-wardrobe-smoke-'));
  const application = path.join(temporary, 'application');
  const data = path.join(temporary, 'user-data');
  const models = path.join(temporary, 'synthetic-models');
  const profile = require(path.join(root, 'dist', 'companion', 'CompanionIdentityGenerator')).DEFAULT_GENERATED_COMPANION_PROFILE;
  try {
    await fs.cp(path.join(root, '.desktop-stage'), application, { recursive: true });
    await fs.mkdir(path.join(data, 'data', 'companion'), { recursive: true });
    await fs.mkdir(path.join(data, 'data', 'ltm'), { recursive: true });
    const memory = `${JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', category: 'projects', content: 'Synthetic memory must survive outfit switching', confidence: 0.8, source: 'manual', createdAt: '2026-10-23T00:00:00.000Z' })}\n`;
    await fs.writeFile(path.join(data, 'data', 'ltm', 'memories.jsonl'), memory);
    await fs.writeFile(path.join(data, 'desktop-host.json'), JSON.stringify({ modelDirectory: models }));
    await fs.writeFile(path.join(data, 'desktop-settings.json'), JSON.stringify({ complete: true, companionMode: 'study', consent: { microphone: false, camera: false, screen: false, memory: false, localFirst: true } }));
    await fs.writeFile(path.join(data, 'data', 'companion', 'generated-profile.json'), JSON.stringify(profile));
    await fs.writeFile(path.join(data, 'data', 'companion', 'presentation.json'), JSON.stringify({ [profile.id]: { modelUrl: '/models/base/base.model3.json', voiceId: 'wardrobe-smoke-voice', parameterMap: { mouthOpen: 'ParamMouthOpenY' } } }));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFf0AAAAASUVORK5CYII=', 'base64');
    for (const variant of ['base', 'day', 'evening']) {
      const directory = path.join(models, variant);
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, `${variant}.model3.json`), JSON.stringify({ Version: 3, FileReferences: { Moc: `${variant}.moc3`, Textures: ['texture.png'] } }));
      await fs.writeFile(path.join(directory, `${variant}.moc3`), 'SYNTHETIC TEST FILE — NOT A LIVE2D MODEL');
      await fs.writeFile(path.join(directory, 'texture.png'), png);
    }
    await fs.writeFile(path.join(models, 'outfit-pack.json'), JSON.stringify({
      format: 'Gepetto Outfit Pack', version: '0.1', id: 'synthetic-smoke-pack', name: 'Synthetic Test Wardrobe',
      baseModel: { id: 'synthetic-base', model: 'base/base.model3.json' }, companionIds: [profile.id],
      variants: ['day', 'evening'].map(id => ({ id, name: id === 'day' ? 'Day' : 'Evening', model: `${id}/${id}.model3.json`, author: { name: 'Synthetic Fixture Artist' }, license: { name: 'Synthetic Test License — test files only', usage: 'internal-development', verified: true }, preview: { image: `${id}/texture.png`, alt: `${id} synthetic fixture preview` } })),
    }));
    const entry = path.join(application, 'harness.cjs');
    await fs.writeFile(entry, harness);
    for (const phase of ['1', '2', '3']) {
      const env = { ...process.env, GEPETTO_WARDROBE_MAIN: path.join(application, 'desktop', 'main.cjs'), GEPETTO_WARDROBE_DATA: data, GEPETTO_WARDROBE_MODELS: models, GEPETTO_WARDROBE_PROFILE: profile.id, GEPETTO_WARDROBE_PHASE: phase, GEPETTO_WARDROBE_SCREENSHOT: path.join(root, 'tmp', 'wardrobe-smoke.png') };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.NODE_OPTIONS;
      env.PATH = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
      await new Promise((resolve, reject) => {
        const child = spawn(require('electron'), [entry], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.on('data', value => process.stdout.write(value));
        child.stderr.on('data', value => process.stderr.write(value));
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Synthetic wardrobe smoke phase ${phase} failed (${code}).`)));
      });
      if (await fs.readFile(path.join(data, 'data', 'ltm', 'memories.jsonl'), 'utf8') !== memory) throw new Error('Wardrobe changed persistent memory.');
    }
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
