const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../source/web/public/character-framing.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const A = '/models/first/first.model3.json', B = '/models/second/second.model3.json';
const DEFAULT = { preset: 'conversation', modelType: 'auto', zoom: 1, offsetX: 0, offsetY: 0 };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const settle = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };

class Element {
  constructor(document) { this.ownerDocument = document; this.listeners = new Map(); this.value = ''; this.disabled = false; this.dataset = {}; this.textContent = ''; }
  addEventListener(event, listener) { this.listeners.set(event, listener); }
  async fire(event) { await this.listeners.get(event)?.(); }
  focus() { this.ownerDocument.activeElement = this; }
}
function fixture(t, options = {}) {
  const document = { activeElement: null }, elements = new Map(), timers = new Map(); let timer = 0;
  const element = id => { if (!elements.has(id)) elements.set(id, new Element(document)); return elements.get(id); };
  const state = { context: { profileId: 'one', companionMode: 'study' }, keys: { [A]: 'root-one:A', [B]: 'root-one:B' },
    preferences: { [A]: { ...DEFAULT }, [B]: { ...DEFAULT, zoom: 1.4, modelType: 'bust' } }, current: { ...DEFAULT }, requests: [], changes: [], resets: 0,
    consent: { microphone: false, memory: false, study: false, localFirst: true }, audio: { playing: true, owner: 'existing' }, enabled: true };
  const renderer = { setFraming(value) { state.current = clone(value); state.changes.push(clone(value)); }, resetFraming() { ++state.resets; state.current = { ...DEFAULT }; },
    getFraming() { return { framing: clone(state.current), diagnostics: { source: 'synthetic', classification: 'full-body', message: 'Manual adjustment remains available.' } }; } };
  const fallback = (url, request) => {
    const body = request.body && JSON.parse(request.body), modelUrl = body?.modelUrl || url.searchParams.get('modelUrl');
    if (request.method === 'POST') state.preferences[modelUrl] = body.framing || { ...DEFAULT };
    return { profileId: state.context.profileId, modelUrl, assetKey: state.keys[modelUrl], framing: state.preferences[modelUrl], enabled: state.enabled };
  };
  const window = { setTimeout(callback) { timers.set(++timer, callback); return timer; }, clearTimeout(id) { timers.delete(id); } };
  const context = vm.createContext({ window, module: { exports: {} }, console }); vm.runInContext(source, context);
  const framing = new window.CompanionCharacterFraming({ element, getContext: () => state.context, getRenderer: () => renderer,
    reload: options.reload ? () => options.reload({ framing, renderer, state }) : undefined,
    request: async (target, request = {}) => {
      const url = new URL(target, 'http://localhost'); state.requests.push({ path: url.pathname, method: request.method || 'GET', body: request.body && JSON.parse(request.body), modelUrl: url.searchParams.get('modelUrl') });
      return options.request ? options.request(url, request, () => fallback(url, request), state) : fallback(url, request);
    },
  });
  t.after(() => framing.dispose());
  return { framing, state, renderer, element, document,
    writes: () => state.requests.filter(request => request.method === 'POST'),
    async load(modelUrl, options = {}) { const record = await framing.prepare(modelUrl, options); if (record) { framing.beginLoad(record, options); renderer.setFraming(record.framing); framing.complete(record, true, options); } return record; },
    async flush() { for (const [id, callback] of [...timers]) { timers.delete(id); callback(); } await framing.serial; await settle(); },
  };
}

test('bounded controls update the existing live view immediately and persist only the per-model framing contract', async t => {
  const h = fixture(t); await h.load(A);
  const consent = clone(h.state.consent), audio = clone(h.state.audio);
  h.element('framing-zoom').focus(); h.element('framing-zoom').value = '2'; await h.element('framing-zoom').fire('input');
  assert.equal(h.state.current.zoom, 2); assert.equal(h.writes().length, 0);
  assert.equal(h.element('framing-zoom-value').textContent, '2.00×');
  assert.equal(h.document.activeElement, h.element('framing-zoom'));
  await h.flush();
  assert.deepEqual(h.writes()[0].body, { profileId: 'one', companionMode: 'study', modelUrl: A, assetKey: 'root-one:A', framing: { ...DEFAULT, zoom: 2 } });
  assert.deepEqual(h.state.consent, consent); assert.deepEqual(h.state.audio, audio);
  assert.ok(h.state.requests.every(request => request.path === '/api/appearance/framing'));
});

test('rapid slider changes debounce and active writes serialize with the latest edit last', async t => {
  const first = deferred(), reached = deferred(); let count = 0;
  const h = fixture(t, { request: async (url, request, fallback) => {
    if (request.method === 'POST' && ++count === 1) { reached.resolve(); await first.promise; }
    return fallback();
  } }); await h.load(A);
  for (const zoom of ['1.1', '1.2', '1.3']) { h.element('framing-zoom').value = zoom; await h.element('framing-zoom').fire('input'); }
  const initial = h.flush(); await reached.promise;
  h.element('framing-zoom').value = '1.8'; await h.element('framing-zoom').fire('input');
  const final = h.flush(); assert.equal(h.writes().length, 1);
  first.resolve(); await initial; await final;
  assert.deepEqual(h.writes().map(write => write.body.framing.zoom), [1.3, 1.8]);
  assert.equal(h.state.preferences[A].zoom, 1.8); assert.equal(h.state.current.zoom, 1.8);
});

test('reset updates the canvas immediately and clears only this model preference', async t => {
  const h = fixture(t); await h.load(B);
  const other = clone(h.state.preferences[A]);
  await h.element('framing-reset').fire('click');
  assert.equal(h.state.resets, 1); assert.deepEqual(h.state.current, DEFAULT);
  await h.flush(); assert.equal(h.writes()[0].body.modelUrl, B); assert.equal(h.writes()[0].body.framing, null);
  assert.deepEqual(h.state.preferences[A], other);
});

test('delayed preference reads cannot retarget a newer successfully loaded model', async t => {
  const delayed = deferred();
  const h = fixture(t, { request: async (url, request, fallback) => !request.method && url.searchParams.get('modelUrl') === A ? delayed.promise : fallback() });
  const old = h.framing.prepare(A); await h.load(B);
  delayed.resolve({ profileId: 'one', modelUrl: A, assetKey: 'root-one:A', framing: { ...DEFAULT, zoom: 2 }, enabled: true });
  assert.equal(await old, null); assert.equal(h.framing.current.modelUrl, B); assert.equal(h.state.current.zoom, 1.4);
});

test('failed or externally stale model loads preserve previous view values and never write target preferences', async t => {
  const h = fixture(t); await h.load(A);
  h.element('framing-zoom').value = '1.6'; await h.element('framing-zoom').fire('input');
  const previous = clone(h.framing.view), target = await h.framing.prepare(B);
  assert.deepEqual(clone(h.framing.view), previous);
  assert.equal(h.element('framing-current').textContent, 'Current model: first');
  h.framing.complete(target, false);
  assert.deepEqual(clone(h.framing.view), previous); assert.equal(h.framing.current.modelUrl, A);
  assert.equal(h.element('framing-zoom').disabled, true); assert.match(h.element('framing-status').textContent, /Previous framing values/);
  assert.equal(h.element('framing-current').textContent, 'Previous model framing: first');
  await h.flush(); assert.equal(h.writes().length, 0);
  const stale = await h.framing.prepare(B); assert.equal(h.framing.complete(stale, true, { isCurrent: () => false }), false);
  assert.deepEqual(clone(h.framing.view), previous);
});

for (const outcome of ['failed', 'stale']) test(`returning to the previous model after a ${outcome} switch keeps its unsaved view without writing automatically`, async t => {
  const h = fixture(t); await h.load(A);
  h.element('framing-zoom').value = '1.6'; await h.element('framing-zoom').fire('input');
  const target = await h.framing.prepare(B);
  h.framing.complete(target, outcome === 'stale', { isCurrent: () => outcome !== 'stale' });
  await h.load(A, { preserveCurrent: true });
  assert.equal(h.state.current.zoom, 1.6, 'older disk preferences must not replace the view retained across the unsuccessful switch');
  assert.equal(h.element('framing-zoom').value, '1.6');
  assert.match(h.element('framing-status').textContent, /temporary framing retained/);
  await h.flush(); assert.equal(h.writes().length, 0, 'returning must not authorize an old pending save');
  assert.equal(h.state.preferences[A].zoom, 1);
  h.element('framing-zoom').value = '1.7'; await h.element('framing-zoom').fire('input'); await h.flush();
  assert.equal(h.state.preferences[A].zoom, 1.7, 'a new explicit adjustment may persist normally');
});

test('a retained unsaved view never crosses an authorized-root key or companion/mode context', async t => {
  for (const changed of ['root', 'context']) {
    const h = fixture(t); await h.load(A);
    h.element('framing-zoom').value = '1.6'; await h.element('framing-zoom').fire('input');
    const target = await h.framing.prepare(B); h.framing.complete(target, false);
    if (changed === 'root') h.state.keys[A] = 'different-root:A';
    else h.state.context = { profileId: 'two', companionMode: 'code' };
    h.state.preferences[A] = { ...DEFAULT, zoom: .8 };
    await h.load(A, { preserveCurrent: true });
    assert.equal(h.state.current.zoom, .8);
    await h.flush(); assert.equal(h.writes().length, 0);
  }
});

test('same asset cache probes retain unsaved local edits; a new root key stages fresh preferences for the same URL', async t => {
  const h = fixture(t); await h.load(A);
  h.element('framing-offset-y').value = '.3'; await h.element('framing-offset-y').fire('input');
  const same = await h.framing.prepare(A, { preserveCurrent: true });
  assert.equal(same.reuse, true); assert.equal(same.framing.offsetY, .3);
  assert.equal(h.element('framing-offset-y').value, '0.3');
  await h.flush(); assert.equal(h.writes().length, 1);
  h.state.keys[A] = 'different-root:A'; h.state.preferences[A] = { ...DEFAULT, zoom: .8 };
  const changed = await h.framing.prepare(A, { preserveCurrent: true });
  assert.equal(changed.reuse, undefined); assert.equal(changed.assetKey, 'different-root:A');
  assert.equal(changed.framing.zoom, .8); assert.equal(h.framing.view.offsetY, .3, 'staged root metadata must not change the prior live view');
  h.renderer.setFraming(changed.framing); h.framing.complete(changed, true);
  assert.equal(h.framing.view.zoom, .8);
});

test('an actual same-asset reload locks controls and commits exactly its staged temporary view', async t => {
  const h = fixture(t); await h.load(A);
  h.element('framing-zoom').value = '1.6'; await h.element('framing-zoom').fire('input');
  const reload = await h.framing.prepare(A, { preserveCurrent: true });
  assert.equal(reload.reuse, true); assert.equal(h.element('framing-zoom').disabled, false);
  assert.equal(h.framing.beginLoad(reload, { isCurrent: () => false }), false);
  assert.equal(h.element('framing-zoom').disabled, false);
  assert.equal(h.framing.beginLoad(reload), true); assert.equal(h.element('framing-zoom').disabled, true);
  h.element('framing-zoom').value = '2'; await h.element('framing-zoom').fire('input');
  assert.equal(reload.framing.zoom, 1.6); assert.equal(h.state.current.zoom, 1.6);
  h.renderer.setFraming(reload.framing); h.framing.complete(reload, true);
  assert.equal(h.element('framing-zoom').value, '1.6'); assert.equal(h.element('framing-zoom').disabled, false);
  assert.match(h.element('framing-status').textContent, /temporary framing retained/);
  await h.flush(); assert.equal(h.writes().length, 0);
});

test('explicit saved-character recovery handles an error and retry, then rejects old load callbacks', async t => {
  let attempts = 0;
  const h = fixture(t, { reload: async ({ framing, renderer }) => {
    if (++attempts === 1) throw new Error('Synthetic recovery error');
    const saved = await framing.prepare(B); framing.beginLoad(saved); renderer.setFraming(saved.framing);
    return framing.complete(saved, true);
  } });
  const failed = await h.framing.prepare(B); h.framing.complete(failed, false);
  assert.equal(h.element('framing-reload').hidden, false); assert.equal(h.element('framing-reload').disabled, false);
  h.element('framing-reload').focus();
  assert.equal(await h.framing.reload(), false); assert.match(h.element('framing-status').textContent, /recovery error/);
  assert.equal(h.element('framing-reload').disabled, false);
  assert.equal(await h.framing.reload(), true); assert.equal(h.framing.current.modelUrl, B);
  assert.equal(h.element('framing-reload').hidden, true); assert.equal(h.element('framing-zoom').disabled, false);
  assert.equal(h.framing.complete(failed, true), false); assert.equal(h.framing.current.modelUrl, B);
  assert.equal(h.writes().length, 0);
});

test('pending recovery blocks duplicate activation and its late error cannot replace a newer model status', async t => {
  const pending = deferred(), entered = deferred();
  const h = fixture(t, { reload: async () => { entered.resolve(); return pending.promise; } });
  await h.load(A); const failed = await h.framing.prepare(B); h.framing.complete(failed, false);
  const recovery = h.framing.reload(); await entered.promise;
  assert.equal(h.element('framing-reload').disabled, true); assert.equal(await h.framing.reload(), false);
  h.state.context = { profileId: 'two', companionMode: 'code' }; await h.load(B);
  const status = h.element('framing-status').textContent;
  pending.reject(new Error('Old recovery failed')); assert.equal(await recovery, false);
  assert.equal(h.element('framing-status').textContent, status); assert.equal(h.framing.current.modelUrl, B);
  assert.equal(h.element('framing-zoom').disabled, false);
});

test('wardrobe preview framing is read only and becomes editable only after saved appearance rebinding', async t => {
  const h = fixture(t); await h.load(A); await h.load(B, { preview: true });
  assert.equal(h.framing.current.modelUrl, B); assert.equal(h.element('framing-zoom').disabled, true);
  assert.match(h.element('framing-status').textContent, /read only/);
  assert.equal(h.element('framing-current').textContent, 'Current model: second (preview)');
  h.element('framing-zoom').value = '2'; await h.element('framing-zoom').fire('input'); await h.flush(); assert.equal(h.writes().length, 0);
  await h.load(A); assert.equal(h.state.current.zoom, 1, 'preview cancel restores the base model preference');
  await h.load(B); assert.equal(h.element('framing-zoom').disabled, false); assert.equal(h.state.current.zoom, 1.4);
});

test('context changes and late save responses cannot update a newer model status', async t => {
  const saved = deferred(), reached = deferred();
  const h = fixture(t, { request: async (url, request, fallback) => { if (request.method === 'POST') { reached.resolve(); return saved.promise; } return fallback(); } });
  await h.load(A); h.element('framing-zoom').value = '2'; await h.element('framing-zoom').fire('input');
  const pending = h.flush(); await reached.promise;
  h.state.context = { profileId: 'two', companionMode: 'code' }; await h.load(B);
  const status = h.element('framing-status').textContent;
  saved.resolve({ profileId: 'one', modelUrl: A, assetKey: 'root-one:A', framing: { ...DEFAULT, zoom: 2 }, enabled: true });
  await pending; assert.equal(h.element('framing-status').textContent, status); assert.equal(h.framing.current.modelUrl, B);
});

test('missing assets, failed metadata and write errors stay explicit and never enable unsafe editing', async t => {
  let fail = false;
  const h = fixture(t, { request: async (url, request, fallback) => { if (fail) throw new Error('Synthetic local storage failure'); return fallback(); } });
  h.state.enabled = false; await h.load(A); assert.equal(h.element('framing-zoom').disabled, true);
  fail = true; await h.load(B); assert.equal(h.element('framing-zoom').disabled, true); assert.match(h.element('framing-status').textContent, /storage failure/);
  fail = false; h.state.enabled = true; await h.load(A); fail = true;
  h.element('framing-zoom').value = '1.7'; await h.element('framing-zoom').fire('input'); await h.flush();
  assert.equal(h.state.current.zoom, 1.7); assert.equal(h.element('framing-status').dataset.status, 'error'); assert.match(h.element('framing-status').textContent, /temporary/);
});
