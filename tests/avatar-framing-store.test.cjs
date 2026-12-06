'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { AvatarFramingStore, AvatarFramingError, DEFAULT_AVATAR_FRAMING, validateAvatarFraming, avatarFramingAssetKey } = require('../dist/companion/AvatarFramingStore');

const allow = async () => true;
const custom = { preset: 'close', modelType: 'bust', zoom: 1.4, offsetX: 0.1, offsetY: -0.2 };
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-framing-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const roots = [path.join(directory, 'authorized-a'), path.join(directory, 'authorized-b')];
  for (const root of roots) {
    await fs.mkdir(path.join(root, 'same model'), { recursive: true });
    // Identity needs file metadata only, not a valid rig or any proprietary bytes.
    await fs.writeFile(path.join(root, 'same model', 'companion.model3.json'), 'Synthetic metadata identity fixture');
  }
  const modelUrl = '/models/same%20model/companion.model3.json';
  const file = path.join(directory, 'user-data', 'data', 'companion', 'avatar-framing.json');
  const store = new AvatarFramingStore(file);
  const key = await avatarFramingAssetKey('profile-one', roots[0], modelUrl);
  return { directory, roots, modelUrl, file, store, key };
}

test('model framing identities separate authorized roots and profiles while normalizing encoded relative URLs', async t => {
  const { roots, modelUrl, key } = await fixture(t);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.notEqual(await avatarFramingAssetKey('profile-one', roots[1], modelUrl), key);
  assert.notEqual(await avatarFramingAssetKey('profile-two', roots[0], modelUrl), key);
  assert.equal(await avatarFramingAssetKey('profile-one', roots[0], '/models/same model/companion.model3.json'), key);
  assert.equal(await avatarFramingAssetKey('profile-one', path.join(roots[0], '.'), modelUrl), key);
});

test('model identity uses metadata without reading model bytes and rejects unavailable or escaping paths', async t => {
  const { directory, roots, modelUrl } = await fixture(t);
  const noRead = () => assert.fail('Framing identity must not read model bytes.');
  const openMock = t.mock.method(fs, 'open', noRead);
  const readMock = t.mock.method(fs, 'readFile', noRead);
  assert.match(await avatarFramingAssetKey('profile-one', roots[0], modelUrl), /^[a-f0-9]{64}$/);
  openMock.mock.restore(); readMock.mock.restore();
  for (const url of ['https://remote.invalid/avatar.model3.json', '/models/../outside.model3.json', '/models/%2e%2e/outside.model3.json', '/models/rig%5cavatar.model3.json', '/models/x%252fy.model3.json', '/models/same%20model/companion.model3.json?x', '/models/missing.model3.json']) {
    await assert.rejects(avatarFramingAssetKey('profile-one', roots[0], url), AvatarFramingError);
  }
  await assert.rejects(avatarFramingAssetKey('profile-one', path.join(directory, 'missing-root'), modelUrl), error => error.status === 409);
  const outside = path.join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'outside.model3.json'), 'Outside synthetic fixture');
  await fs.symlink(outside, path.join(roots[0], 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(avatarFramingAssetKey('profile-one', roots[0], '/models/escape/outside.model3.json'), error => error.status === 409);
});

test('framing validates exact fields, finite ranges and enumerated choices without coercion', () => {
  assert.deepEqual(validateAvatarFraming(DEFAULT_AVATAR_FRAMING), DEFAULT_AVATAR_FRAMING);
  for (const zoom of [0.5, 2.5]) assert.equal(validateAvatarFraming({ ...custom, zoom }).zoom, zoom);
  for (const offset of [-0.75, 0.75]) assert.equal(validateAvatarFraming({ ...custom, offsetX: offset, offsetY: offset }).offsetX, offset);
  for (const input of [null, [], {}, { ...custom, zoom: NaN }, { ...custom, zoom: Infinity }, { ...custom, zoom: '1' }, { ...custom, zoom: 0.49 }, { ...custom, zoom: 2.51 },
    { ...custom, offsetX: -0.751 }, { ...custom, offsetY: 0.751 }, { ...custom, offsetY: -Infinity }, { ...custom, preset: 'full' }, { ...custom, modelType: 'vrm' },
    { ...custom, modelType: { toString: () => 'bust' } }, { ...custom, consent: true }, { ...custom, modelUrl: '/models/a.model3.json' }]) {
    assert.throws(() => validateAvatarFraming(input), error => error instanceof AvatarFramingError && error.status === 400);
  }
});

test('local sidecar persists isolated preferences, exposes no path/profile text and resets only its target key', async t => {
  const { directory, roots, modelUrl, file, store, key } = await fixture(t);
  const other = await avatarFramingAssetKey('profile-two', roots[1], modelUrl);
  assert.deepEqual(await store.get(key), DEFAULT_AVATAR_FRAMING);
  await assert.rejects(fs.access(file), { code: 'ENOENT' });
  assert.deepEqual(await store.update(key, custom, allow), custom);
  await store.update(other, { ...custom, zoom: 1.7 }, allow);
  const persisted = await fs.readFile(file, 'utf8');
  assert.ok(!persisted.includes(directory));
  assert.ok(!persisted.includes('profile-one'));
  assert.ok(!persisted.includes('same model'));
  const restarted = new AvatarFramingStore(file);
  assert.deepEqual(await restarted.get(key), custom);
  assert.deepEqual(await restarted.update(key, null, allow), DEFAULT_AVATAR_FRAMING);
  assert.deepEqual(await restarted.get(key), DEFAULT_AVATAR_FRAMING);
  assert.equal((await restarted.get(other)).zoom, 1.7);
  const copy = await restarted.get(other); copy.zoom = 2;
  assert.equal((await restarted.get(other)).zoom, 1.7, 'returned preferences do not mutate saved records');
});

test('stale guards reject before persistence and again after asynchronous temporary writes', async t => {
  const { store, key, file } = await fixture(t);
  await store.update(key, custom, allow);
  const before = await fs.readFile(file, 'utf8');
  await assert.rejects(store.update(key, { ...custom, zoom: 2 }, async () => false), error => error.status === 409);
  let checks = 0;
  await assert.rejects(store.update(key, null, async () => ++checks === 1), error => error.status === 409);
  assert.equal(checks, 2);
  assert.equal(await fs.readFile(file, 'utf8'), before);
  assert.deepEqual((await fs.readdir(path.dirname(file))).sort(), ['avatar-framing.json'], 'rejected writes remove temporary files');
  await assert.rejects(store.update(key, custom, async () => { throw new Error('Current context unavailable'); }), /Current context unavailable/);
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('serialized writes revalidate queued context and recover after rejection without losing independent entries', async t => {
  const { roots, modelUrl, store, key } = await fixture(t);
  const other = await avatarFramingAssetKey('profile-two', roots[0], modelUrl);
  const entered = deferred(), release = deferred();
  let firstCheck = true, secondAllowed = true, secondChecks = 0;
  const first = store.update(key, custom, async () => {
    if (firstCheck) { firstCheck = false; entered.resolve(); await release.promise; }
    return true;
  });
  await entered.promise;
  const second = store.update(other, custom, async () => { secondChecks++; return secondAllowed; });
  const rejected = assert.rejects(second, error => error.status === 409);
  assert.equal(secondChecks, 0, 'queued writes must not validate against a stale context before their turn');
  secondAllowed = false; release.resolve();
  await first; await rejected;
  assert.deepEqual(await store.get(key), custom);
  assert.deepEqual(await store.get(other), DEFAULT_AVATAR_FRAMING);
  await Promise.all([store.update(key, { ...custom, zoom: 1.6 }, allow), store.update(other, { ...custom, zoom: 1.8 }, allow)]);
  assert.equal((await store.get(key)).zoom, 1.6);
  assert.equal((await store.get(other)).zoom, 1.8);
});

test('failed atomic rename preserves the existing sidecar and subsequent saves remain usable', async t => {
  const { store, key, file } = await fixture(t);
  await store.update(key, custom, allow);
  const before = await fs.readFile(file, 'utf8');
  const rename = t.mock.method(fs, 'rename', async () => { throw new Error('Synthetic rename failure'); });
  await assert.rejects(store.update(key, { ...custom, zoom: 2 }, allow), /Synthetic rename failure/);
  rename.mock.restore();
  assert.equal(await fs.readFile(file, 'utf8'), before);
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['avatar-framing.json']);
  await store.update(key, { ...custom, zoom: 2 }, allow);
  assert.equal((await store.get(key)).zoom, 2);
});

test('corrupt/oversized sidecars are preserved and entry counts remain bounded', async t => {
  const { store, key, file } = await fixture(t);
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (const content of ['{broken', ' '.repeat(256 * 1024 + 1), JSON.stringify({ schemaVersion: 1, entries: { invalid: custom } })]) {
    await fs.writeFile(file, content);
    await assert.rejects(store.get(key), error => error.status === 503);
    await assert.rejects(store.update(key, custom, allow), error => error.status === 503);
    assert.equal(await fs.readFile(file, 'utf8'), content);
  }
  const entries = Object.fromEntries(Array.from({ length: 512 }, (_, index) => [createHash('sha256').update(`synthetic-${index}`).digest('hex'), custom]));
  const content = JSON.stringify({ schemaVersion: 1, entries });
  await fs.writeFile(file, content);
  await assert.rejects(store.update(key, custom, allow), error => error.status === 409);
  assert.equal(await fs.readFile(file, 'utf8'), content);
  await assert.rejects(store.get('../not-an-asset-key'), error => error.status === 400);
});
