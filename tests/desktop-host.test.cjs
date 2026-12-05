'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { isCompanionURL, mediaAllowed } = require('../desktop/security.cjs');
const { migrateLegacyData } = require('../desktop/migration.cjs');

test('desktop grants media only to explicitly consented capture types', () => {
  assert.equal(mediaAllowed('media', { mediaTypes: ['audio'] }, {}), false);
  assert.equal(mediaAllowed('media', { mediaTypes: ['audio'] }, { microphone: true }), true);
  assert.equal(mediaAllowed('media', { mediaTypes: ['audio', 'video'] }, { microphone: true }), false);
  assert.equal(mediaAllowed('media', { mediaTypes: ['video'] }, { camera: true }), true);
  assert.equal(mediaAllowed('display-capture', {}, { screen: true }), false);
  assert.equal(mediaAllowed('media', {}, { microphone: true, camera: true }), false);
  assert.equal(mediaAllowed('notifications', {}, {}), false);
});

test('desktop token scope matches the owned origin exactly', () => {
  const origin = 'http://127.0.0.1:49152';
  assert.equal(isCompanionURL(`${origin}/api/chat`, origin), true);
  assert.equal(isCompanionURL(`blob:${origin}/recording`, origin), true);
  for (const candidate of ['http://127.0.0.1:49153/api/chat', 'http://localhost:49152/', 'http://127.0.0.1.evil.test:49152/', 'https://example.org/', 'file:///C:/secrets', 'invalid']) {
    assert.equal(isCompanionURL(candidate, origin), false, candidate);
  }
  assert.equal(isCompanionURL(origin, undefined), false);
});

test('legacy migration keeps original data, current records, secrets and consent private', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-migration-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'legacy');
  const userData = path.join(root, 'user');
  await fs.mkdir(path.join(legacy, 'data', 'ltm'), { recursive: true });
  await fs.mkdir(path.join(legacy, 'data', 'dashboard'), { recursive: true });
  await fs.mkdir(path.join(legacy, 'data', 'companion'), { recursive: true });
  await fs.mkdir(path.join(userData, 'data', 'dashboard'), { recursive: true });
  const memoryContent = `${JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', content: 'remember', category: 'projects', confidence: 0.75, source: 'manual', createdAt: '2026-10-23T00:00:00.000Z' })}\n`;
  await fs.writeFile(path.join(legacy, 'data', 'ltm', 'memories.jsonl'), memoryContent);
  await fs.writeFile(path.join(legacy, 'data', 'dashboard', 'tasks.json'), '[{"id":"old"}]');
  await fs.writeFile(path.join(userData, 'data', 'dashboard', 'tasks.json'), '[{"id":"current"}]');
  await fs.writeFile(path.join(legacy, 'data', 'companion', 'presentation.json'), '{invalid');
  await fs.writeFile(path.join(legacy, '.env'), 'OPENAI_API_KEY=do-not-copy');
  await fs.writeFile(path.join(legacy, 'desktop-settings.json'), '{"consent":{"microphone":true}}');
  const result = await migrateLegacyData(legacy, userData);
  assert.deepEqual(result.copied, ['data/ltm/memories.jsonl']);
  assert.equal(await fs.readFile(path.join(legacy, 'data', 'ltm', 'memories.jsonl'), 'utf8'), memoryContent);
  assert.equal(await fs.readFile(path.join(userData, 'data', 'dashboard', 'tasks.json'), 'utf8'), '[{"id":"current"}]');
  await assert.rejects(fs.access(path.join(userData, '.env')));
  await assert.rejects(fs.access(path.join(userData, 'desktop-settings.json')));
  await assert.rejects(fs.access(path.join(userData, 'data', 'companion', 'presentation.json')));
});

test('legacy migration rejects source junctions escaping the chosen directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-migration-links-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'legacy');
  const outside = path.join(root, 'outside');
  const userData = path.join(root, 'user');
  await fs.mkdir(path.join(legacy, 'data'), { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'memories.jsonl'), '{"text":"outside"}\n');
  await fs.symlink(outside, path.join(legacy, 'data', 'ltm'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = await migrateLegacyData(legacy, userData);
  assert.equal(result.copied.length, 0);
  await assert.rejects(fs.access(path.join(userData, 'data', 'ltm', 'memories.jsonl')));
});

test('legacy migration rejects JSON with invalid storage shapes and unsafe presentation URLs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gepetto-migration-shapes-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'legacy');
  const userData = path.join(root, 'user');
  for (const directory of ['ltm', 'dashboard', 'companion']) await fs.mkdir(path.join(legacy, 'data', directory), { recursive: true });
  await fs.writeFile(path.join(legacy, 'data', 'ltm', 'memories.jsonl'), '{"content":"missing fields"}\n');
  await fs.writeFile(path.join(legacy, 'data', 'dashboard', 'tasks.json'), 'null');
  await fs.writeFile(path.join(legacy, 'data', 'companion', 'generated-profile.json'), '{}');
  await fs.writeFile(path.join(legacy, 'data', 'companion', 'presentation.json'), '{"mode:study":{"modelUrl":"/models/%2e%2e/private.model3.json"}}');
  const result = await migrateLegacyData(legacy, userData);
  assert.equal(result.copied.length, 0);
  assert.equal(result.skipped.length, 4);
});
