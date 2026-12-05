const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { WardrobeStore, WardrobeValidationError } = require('../dist/wardrobe/WardrobeStore');

// These deliberately tiny fake exports test paths and state. They are not
// renderable models, licensed character assets, or evidence of redistribution rights.
const modelJson = () => ({ Version: 3, FileReferences: { Moc: 'rig.moc3', Textures: ['texture.png'], Physics: 'rig.physics3.json', Pose: 'rig.pose3.json' } });
const variant = (id, folder) => ({
  id, name: `Synthetic ${id}`, model: `${folder}/rig.model3.json`,
  author: { name: 'Synthetic test fixture author', url: 'https://example.invalid/fixture-author' },
  license: { name: 'Synthetic fixture metadata only', url: 'https://example.invalid/fixture-license', usage: 'internal-development', verified: true },
  preview: { image: `${folder}/preview.png`, alt: `Synthetic ${id} preview` },
});
async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'gepetto-wardrobe-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'authorized models');
  for (const folder of ['Base', 'First Outfit', 'Second']) {
    await fs.mkdir(join(root, folder), { recursive: true });
    await fs.writeFile(join(root, folder, 'rig.model3.json'), JSON.stringify(modelJson()));
    for (const name of ['rig.moc3', 'texture.png', 'preview.png']) await fs.writeFile(join(root, folder, name), `synthetic-${name}`);
    for (const name of ['rig.physics3.json', 'rig.pose3.json']) await fs.writeFile(join(root, folder, name), '{}');
  }
  const pack = {
    format: 'Gepetto Outfit Pack', version: '0.1', id: 'synthetic-pack', name: 'Synthetic test pack',
    baseModel: { id: 'synthetic-base', model: 'Base/rig.model3.json' }, companionIds: ['profile-one'],
    variants: [variant('first', 'First Outfit'), variant('second', 'Second')],
  };
  const manifestPath = join(root, 'outfit-pack.json');
  const savePack = () => fs.writeFile(manifestPath, JSON.stringify(pack));
  await savePack();
  const selectionPath = join(directory, 'userData', 'outfits.json');
  const store = new WardrobeStore(() => root, selectionPath);
  const presentation = { profileId: 'profile-one', modelUrl: '/models/Base/rig.model3.json', voiceId: 'selected-voice', parameterMap: { mouthOpen: 'CustomMouth' } };
  return { directory, root, pack, manifestPath, savePack, selectionPath, store, presentation };
}

test('two synthetic compatible exports preview without persistence and equip without changing voice or companion state', async t => {
  const { directory, pack, selectionPath, root, store, presentation } = await fixture(t);
  const original = structuredClone(presentation);
  const unrelated = { profile: 'personality', memory: ['private memory'], chat: ['private chat'], mode: 'study' };
  const unrelatedPath = join(directory, 'companion-state.json');
  const unrelatedText = JSON.stringify(unrelated);
  await fs.writeFile(unrelatedPath, unrelatedText);
  const catalog = await store.catalog(presentation);
  assert.equal(catalog.packName, pack.name);
  assert.equal(catalog.equippedId, null);
  assert.equal(catalog.items.length, 2);
  assert.ok(catalog.items.every(item => item.available));
  assert.equal(catalog.items[0].preview.image, '/models/First%20Outfit/preview.png');
  assert.deepEqual(catalog.items[0].author, pack.variants[0].author);
  assert.deepEqual(catalog.items[0].license, pack.variants[0].license);

  const preview = await store.validate(presentation, 'first');
  assert.equal(preview.modelUrl, '/models/First%20Outfit/rig.model3.json');
  await assert.rejects(fs.access(selectionPath), { code: 'ENOENT' });
  assert.deepEqual(await store.equip(presentation, 'first'), preview);
  assert.deepEqual(presentation, original, 'underlying base presentation is never mutated');
  assert.equal(preview.voiceId, presentation.voiceId);
  assert.deepEqual(preview.parameterMap, presentation.parameterMap);
  const reopened = new WardrobeStore(() => root, selectionPath);
  assert.deepEqual(await reopened.resolve(presentation), preview);
  assert.equal((await reopened.catalog(presentation)).equippedId, 'first');
  assert.equal((await reopened.catalog(presentation)).currentName, 'Synthetic first');
  assert.equal((await reopened.equip(presentation, 'second')).modelUrl, '/models/Second/rig.model3.json');
  assert.deepEqual(await reopened.equip(presentation, null), presentation);
  assert.deepEqual(await reopened.resolve(presentation), presentation);
  assert.equal(await fs.readFile(unrelatedPath, 'utf8'), unrelatedText);
  assert.deepEqual(await fs.readdir(join(directory, 'userData')), ['outfits.json'], 'atomic write leaves no temporary files');
});

test('compatibility is exact for the profile and underlying base model; stale selections recover without deletion', async t => {
  const { store, presentation, selectionPath, pack, savePack } = await fixture(t);
  await store.equip(presentation, 'first');
  const saved = await fs.readFile(selectionPath, 'utf8');
  for (const incompatible of [
    { ...presentation, profileId: 'profile-other' },
    { ...presentation, modelUrl: '/models/Second/rig.model3.json' },
    { ...presentation, modelUrl: null },
  ]) {
    const catalog = await store.catalog(incompatible);
    assert.ok(catalog.items.every(item => !item.available));
    assert.deepEqual(await store.resolve(incompatible), incompatible);
    await assert.rejects(store.equip(incompatible, 'second'), WardrobeValidationError);
    await assert.rejects(store.validate(incompatible, 'first'), WardrobeValidationError);
  }
  pack.baseModel.id = 'different-base';
  await savePack();
  assert.deepEqual(await store.resolve(presentation), presentation);
  assert.match((await store.catalog(presentation)).notice, /no longer matches/);
  assert.equal(await fs.readFile(selectionPath, 'utf8'), saved, 'recovery preserves original selection');
});

test('missing exports, textures and optional renderer references disable outfits and preserve a valid saved selection', async t => {
  const { root, store, selectionPath, presentation } = await fixture(t);
  await store.equip(presentation, 'first');
  const saved = await fs.readFile(selectionPath, 'utf8');
  for (const filename of ['rig.model3.json', 'rig.moc3', 'texture.png', 'rig.physics3.json', 'rig.pose3.json', 'preview.png']) {
    const path = join(root, 'First Outfit', filename);
    const content = await fs.readFile(path);
    await fs.unlink(path);
    const catalog = await store.catalog(presentation);
    assert.equal(catalog.items.find(item => item.id === 'first').available, false, filename);
    assert.equal(catalog.items.find(item => item.id === 'second').available, true, filename);
    assert.equal(catalog.equippedId, null);
    assert.match(catalog.notice, /saved outfit is unavailable/);
    assert.deepEqual(await store.resolve(presentation), presentation);
    await assert.rejects(store.equip(presentation, 'first'), WardrobeValidationError);
    assert.equal(await fs.readFile(selectionPath, 'utf8'), saved);
    await fs.writeFile(path, content);
    assert.equal((await store.resolve(presentation)).modelUrl, '/models/First%20Outfit/rig.model3.json', 'restored export recovers existing selection');
  }
});

test('unverified or malformed rights and attribution metadata never enable preview or equip', async t => {
  const { pack, savePack, store, presentation, selectionPath } = await fixture(t);
  const valid = structuredClone(pack.variants[0]);
  for (const change of [
    item => { item.license.verified = false; },
    item => { item.license.verified = 'true'; },
    item => { item.license.name = ''; },
    item => { item.license.usage = 'commercial'; },
    item => { delete item.author; },
    item => { item.author.url = 'javascript:alert(1)'; },
    item => { item.license.url = 'https://name:secret@example.invalid/license'; },
  ]) {
    pack.variants[0] = structuredClone(valid);
    change(pack.variants[0]); await savePack();
    const catalog = await store.catalog(presentation);
    assert.equal(catalog.items[0].available, false);
    assert.equal(catalog.items[0].preview, undefined);
    assert.equal(catalog.items[1].available, true);
    await assert.rejects(store.validate(presentation, 'first'), WardrobeValidationError);
    await assert.rejects(store.equip(presentation, 'first'), WardrobeValidationError);
    await assert.rejects(fs.access(selectionPath), { code: 'ENOENT' });
  }
});

test('manifest paths and model references reject traversal, external URLs, executables and encoded escapes', async t => {
  const { root, pack, savePack, store, presentation } = await fixture(t);
  const valid = structuredClone(pack.variants[0]);
  for (const path of ['../outside.model3.json', '/absolute.model3.json', 'C:/outside.model3.json', 'https://external.invalid/a.model3.json', 'First%20Outfit/rig.model3.json', 'First Outfit/../Second/rig.model3.json', 'First Outfit\\rig.model3.json', 'First Outfit/rig.model3.json?x', 'First Outfit/rig.js']) {
    pack.variants[0] = { ...valid, model: path }; await savePack();
    assert.equal((await store.catalog(presentation)).items[0].available, false, path);
    await assert.rejects(store.validate(presentation, 'first'), WardrobeValidationError, path);
  }
  pack.variants[0] = valid; await savePack();
  const path = join(root, 'First Outfit', 'rig.model3.json');
  for (const refs of [
    { Moc: '../../outside.moc3' }, { Moc: 'https://external.invalid/a.moc3' }, { Moc: '%2e%2e/outside.moc3' },
    { Textures: ['https://external.invalid/texture.png'] }, { Textures: ['texture.js'] }, { Textures: [] },
    { Physics: '../Base/rig.physics3.json' }, { Pose: 'file:///rig.pose3.json' },
  ]) {
    const model = modelJson(); Object.assign(model.FileReferences, refs);
    await fs.writeFile(path, JSON.stringify(model));
    await assert.rejects(store.validate(presentation, 'first'), WardrobeValidationError);
    assert.equal((await store.catalog(presentation)).items[1].available, true);
  }
});

test('junction escapes are rejected for models and the pack location', async t => {
  const { directory, root, pack, savePack, store, presentation, manifestPath } = await fixture(t);
  const outside = join(directory, 'outside-authorized-root');
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'rig.model3.json'), JSON.stringify(modelJson()));
  await fs.symlink(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  pack.variants[0].model = 'escape/rig.model3.json'; await savePack();
  await assert.rejects(store.validate(presentation, 'first'), /outside the authorized/);
  assert.equal((await store.catalog(presentation)).items[1].available, true);
  await fs.unlink(manifestPath);
  // An escaping junction cannot masquerade as the expected manifest file.
  await fs.symlink(outside, manifestPath, process.platform === 'win32' ? 'junction' : 'dir');
  const linkedStore = new WardrobeStore(() => root, join(directory, 'linked-outfits.json'));
  const catalog = await linkedStore.catalog(presentation);
  assert.equal(catalog.items.length, 0);
  assert.match(catalog.notice, /outside the authorized/);
});

test('invalid whole manifests and corrupt selections fail safely without overwriting original local data', async t => {
  const { directory, root, manifestPath, store, presentation, selectionPath, savePack } = await fixture(t);
  for (const content of ['{broken', JSON.stringify({ version: '0.2' }), ' '.repeat(256 * 1024 + 1)]) {
    await fs.writeFile(manifestPath, content);
    const catalog = await store.catalog(presentation);
    assert.deepEqual(catalog.items, []);
    assert.ok(catalog.notice);
    assert.deepEqual(await store.resolve(presentation), presentation);
    await assert.rejects(store.validate(presentation, 'first'), WardrobeValidationError);
  }
  await savePack();
  await fs.mkdir(join(directory, 'userData'));
  await fs.writeFile(selectionPath, 'do not overwrite corrupt original');
  assert.deepEqual(await store.resolve(presentation), presentation);
  assert.match((await store.catalog(presentation)).notice, /original file has been kept/);
  await assert.rejects(store.equip(presentation, 'first'), WardrobeValidationError);
  assert.equal(await fs.readFile(selectionPath, 'utf8'), 'do not overwrite corrupt original');
  const absent = new WardrobeStore(() => join(root, 'not-installed'), join(directory, 'absent.json'));
  assert.match((await absent.catalog(presentation)).notice, /No local outfit pack/);
});

test('serialized updates preserve independent profile selections including prototype-like imported IDs', async t => {
  const { root, pack, savePack, selectionPath, store, presentation } = await fixture(t);
  pack.companionIds.push('__proto__'); await savePack();
  const imported = { ...presentation, profileId: '__proto__', voiceId: 'imported-voice' };
  await Promise.all([store.equip(presentation, 'first'), store.equip(imported, 'second')]);
  const reopened = new WardrobeStore(() => root, selectionPath);
  assert.equal((await reopened.resolve(presentation)).modelUrl, '/models/First%20Outfit/rig.model3.json');
  assert.equal((await reopened.resolve(imported)).modelUrl, '/models/Second/rig.model3.json');
  assert.equal((await reopened.resolve(imported)).voiceId, 'imported-voice');
  const saved = JSON.parse(await fs.readFile(selectionPath, 'utf8'));
  assert.equal(saved['profile-one'].variantId, 'first');
  assert.equal(saved['__proto__'].variantId, 'second');
});
