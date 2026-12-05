const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { fork } = require('node:child_process');

test('wardrobe HTTP preview is temporary; equip overlays only the model and survives restart with invalid asset recovery', { timeout: 30000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-wardrobe-http-'));
  const root = path.resolve(__dirname, '..');
  const models = path.join(directory, 'models');
  const userData = path.join(directory, 'user-data');
  const token = 'wardrobe-http-authentication-synthetic-test';
  let child;
  let address;
  async function stop() {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.send({ type: 'shutdown' });
    await exited;
  }
  t.after(async () => { await stop(); await fs.rm(directory, { recursive: true, force: true }); });
  async function start() {
    child = fork(path.join(root, 'dist/web/server.js'), [], {
      cwd: directory,
      env: { ...process.env, GEPETTO_DESKTOP: '1', GEPETTO_DATA_DIR: userData, GEPETTO_RESOURCE_DIR: root,
        GEPETTO_SESSION_TOKEN: token, PORT: '0', LIVE2D_MODELS_DIR: models, LIVE2D_MODEL_URL: '',
        OPENAI_API_KEY: '', TYPECAST_API_KEY: '', ROBOT_BODY_BACKEND: 'native' },
      silent: true,
    });
    child.stdout.resume(); child.stderr.resume();
    address = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('Wardrobe backend did not become ready')); }, 5000);
      child.once('error', reject);
      child.on('message', message => { if (message.type === 'ready') { clearTimeout(timer); resolve(`http://127.0.0.1:${message.port}`); } });
    });
  }
  async function request(url, body) {
    const response = await fetch(address + url, { headers: { 'X-Gepetto-Session': token, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  }
  // These bytes test local routing and preflight, not Cubism rendering or actual licensed assets.
  for (const name of ['base', 'day', 'evening']) {
    const destination = path.join(models, name); await fs.mkdir(destination, { recursive: true });
    await fs.writeFile(path.join(destination, `${name}.model3.json`), JSON.stringify({ Version: 3, FileReferences: { Moc: 'rig.moc3', Textures: ['texture.png'] } }));
    await fs.writeFile(path.join(destination, 'rig.moc3'), 'synthetic fixture');
    await fs.writeFile(path.join(destination, 'texture.png'), 'synthetic fixture');
  }
  await start();
  const profile = (await request('/api/companion/profile')).body;
  await fs.writeFile(path.join(models, 'outfit-pack.json'), JSON.stringify({
    format: 'Gepetto Outfit Pack', version: '0.1', id: 'synthetic-http', name: 'Synthetic test pack',
    baseModel: { id: 'synthetic-rig', model: 'base/base.model3.json' }, companionIds: [profile.id],
    variants: ['day', 'evening'].map(id => ({ id, name: `${id} fixture`, model: `${id}/${id}.model3.json`,
      author: { name: 'Test fixture author' }, license: { name: 'Synthetic test data only', usage: 'internal-development', verified: true } })),
  }));
  await request('/api/companion/presentation', { profileId: profile.id, modelUrl: '/models/base/base.model3.json', voiceId: 'test-voice', parameterMap: { mouthOpen: 'TestMouth' } });
  const catalog = await request('/api/wardrobe?companionMode=study');
  assert.equal(catalog.body.items.filter(item => item.available).length, 2);
  const preview = await request('/api/wardrobe/preview', { profileId: profile.id, companionMode: 'study', variantId: 'day' });
  assert.equal(preview.body.presentation.modelUrl, '/models/day/day.model3.json');
  assert.equal((await request('/api/companion/presentation?companionMode=study')).body.modelUrl, '/models/base/base.model3.json');
  await assert.rejects(fs.access(path.join(userData, 'data/companion/outfits.json')));
  const equipped = await request('/api/wardrobe/equip', { profileId: profile.id, companionMode: 'study', variantId: 'evening' });
  assert.equal(equipped.status, 200);
  assert.equal(equipped.body.presentation.voiceId, 'test-voice');
  assert.deepEqual(equipped.body.presentation.parameterMap, { mouthOpen: 'TestMouth' });
  assert.deepEqual((await request('/api/companion/profile')).body, profile);
  const savedBase = JSON.parse(await fs.readFile(path.join(userData, 'data/companion/presentation.json'), 'utf8'));
  assert.equal(savedBase[profile.id].modelUrl, '/models/base/base.model3.json');
  assert.equal((await request('/api/wardrobe/equip', { profileId: 'stale-profile', variantId: 'day' })).status, 400);
  assert.equal((await request('/api/wardrobe/preview', { variantId: '../outside' })).status, 400);
  await stop(); await start();
  assert.equal((await request('/api/companion/presentation?companionMode=study')).body.modelUrl, '/models/evening/evening.model3.json');
  assert.equal((await request('/api/companion/presentation?companionMode=study')).body.baseModelUrl, '/models/base/base.model3.json');
  const voiceUpdate = await request('/api/companion/presentation', { profileId: profile.id, voiceId: 'new-test-voice' });
  assert.equal(voiceUpdate.body.modelUrl, '/models/evening/evening.model3.json');
  assert.equal(voiceUpdate.body.baseModelUrl, '/models/base/base.model3.json');
  assert.equal((await request('/api/wardrobe?companionMode=study')).body.equippedId, 'evening');
  await fs.unlink(path.join(models, 'evening/texture.png'));
  assert.equal((await request('/api/companion/presentation?companionMode=study')).body.modelUrl, '/models/base/base.model3.json');
  const missing = await request('/api/wardrobe?companionMode=study');
  assert.match(missing.body.notice, /unavailable/i);
  assert.equal((await request('/api/wardrobe/equip', { variantId: 'evening' })).status, 400);
  assert.equal((await request('/api/wardrobe/equip', { variantId: null })).status, 200);
});
