const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../source/web/public/appearance-studio.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const settle = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };
const A = '/models/first/first.model3.json', B = '/models/second/second.model3.json';

class Element {
  constructor(document, tagName = 'div') { this.ownerDocument = document; this.tagName = tagName; this.children = []; this.listeners = new Map(); this.value = ''; this.disabled = false; this.hidden = false; this.dataset = {}; this.attributes = {}; this.ownText = ''; }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  set innerHTML(_) { throw new Error('Model metadata must never become HTML.'); }
  addEventListener(event, listener) { this.listeners.set(event, [...(this.listeners.get(event) || []), listener]); }
  setAttribute(name, value) { this.attributes[name] = value; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.ownText = ''; this.children = children; }
  focus() { this.ownerDocument.activeElement = this; }
  async fire(event) { if (this.disabled && event === 'click') return; for (const listener of this.listeners.get(event) || []) await listener({ target: this }); }
  click() { return this.fire('click'); }
}

async function fixture(t, options = {}) {
  const elements = new Map();
  const document = { createElement: tag => new Element(document, tag) };
  const element = id => { if (!elements.has(id)) elements.set(id, new Element(document)); return elements.get(id); };
  const state = {
    context: { profileId: 'companion-one', companionMode: 'study' }, idle: true,
    presentation: { profileId: 'companion-one', modelUrl: A, baseModelUrl: A, voiceId: 'independent-voice', parameterMap: { mouthOpen: 'MyMouth' }, backend: 'native' },
    models: [{ label: 'First/first.model3.json', modelUrl: A }, { label: 'Second/second.model3.json', modelUrl: B }],
    equippedId: null, consent: { microphone: false, memory: false, study: false, localFirst: true },
    confirms: [], rendered: [], before: 0, requests: [], pickerCalls: 0, runtimeCalls: 0,
  };
  const window = { document, confirm: message => { state.confirms.push(message); return options.confirm !== false; } };
  if (options.desktop) window.gepettoDesktop = {
    getState: () => options.getState ? options.getState() : Promise.resolve({ runtime: { status: 'ready', message: 'Prepared runtime ready.' } }),
    chooseModelDirectory: async () => { ++state.pickerCalls; return options.chooseFolder ? options.chooseFolder() : { canceled: true }; },
    chooseRuntimeDirectory: async () => { ++state.runtimeCalls; return options.chooseRuntime ? options.chooseRuntime() : { canceled: true }; },
  };
  const context = vm.createContext({ window, document, console, module: { exports: {} } });
  vm.runInContext(source, context, { filename: 'appearance-studio.js' });
  const fallback = (url, request = {}) => {
    if (url.pathname === '/api/appearance/models') return { models: clone(state.models) };
    if (url.pathname === '/api/wardrobe') return { profileId: state.context.profileId, equippedId: state.equippedId, items: [] };
    if (url.pathname === '/api/wardrobe/equip') { state.equippedId = null; state.presentation.modelUrl = state.presentation.baseModelUrl; return { presentation: clone(state.presentation) }; }
    if (url.pathname === '/api/companion/presentation') {
      if (request.method === 'POST') {
        const body = JSON.parse(request.body);
        const oldBase = state.presentation.baseModelUrl;
        const effective = body.modelUrl === oldBase ? state.presentation.modelUrl : body.modelUrl;
        state.presentation = { ...state.presentation, ...body, modelUrl: effective, baseModelUrl: body.modelUrl };
      }
      return clone(state.presentation);
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  };
  const request = async (url, request = {}) => {
    const parsed = new URL(url, 'http://localhost');
    state.requests.push({ path: parsed.pathname, method: request.method || 'GET', body: request.body && JSON.parse(request.body) });
    return options.request ? options.request(parsed, request, () => fallback(parsed, request), state) : fallback(parsed, request);
  };
  const studio = new window.CompanionAppearanceStudio({ element, request, getContext: () => state.context, getIdle: () => state.idle,
    beforeChange: async () => { ++state.before; if (options.beforeChange) await options.beforeChange(); },
    render: async (presentation, owner) => { state.rendered.push(clone(presentation)); return options.render ? options.render(presentation, owner, state) : true; },
  });
  t.after(() => studio.dispose());
  await settle();
  return { studio, state, element, window, exports: context.module.exports,
    writes: () => state.requests.filter(request => request.method === 'POST'),
  };
}

test('cards stage a selection without rendering or writing; Use changes only the model and preserves companion settings', async t => {
  const h = await fixture(t);
  const consent = clone(h.state.consent), voice = h.state.presentation.voiceId, parameters = clone(h.state.presentation.parameterMap);
  await h.element('studio-models').children[1].click();
  assert.equal(h.studio.selected.modelUrl, B);
  assert.match(h.element('studio-selection').textContent, /not a live preview/);
  assert.equal(h.writes().length, 0); assert.equal(h.state.rendered.length, 0);
  await h.element('studio-use').click(); await settle();
  assert.deepEqual(h.writes().map(write => write.body), [{ profileId: 'companion-one', companionMode: 'study', modelUrl: B }]);
  assert.equal(h.state.presentation.voiceId, voice); assert.deepEqual(h.state.presentation.parameterMap, parameters);
  assert.deepEqual(h.state.consent, consent);
  assert.equal(h.state.context.profileId, 'companion-one'); assert.equal(h.state.context.companionMode, 'study');
  assert.equal(h.state.rendered.length, 1); assert.equal(h.state.before, 1);
  assert.match(h.element('studio-status').textContent, /Selection saved\. Model resources loaded/);
  assert.equal(h.element('studio-folder').hidden, true); assert.equal(h.state.pickerCalls, 0);
});

test('same-base selection preserves the equipped outfit without an unequip or voice/map patch', async t => {
  const h = await fixture(t);
  h.state.equippedId = 'outfit'; h.state.presentation.modelUrl = '/models/first/outfit.model3.json';
  assert.equal((await h.studio.selectModel(A)).status, 'ready');
  assert.equal(h.state.equippedId, 'outfit'); assert.equal(h.state.confirms.length, 0);
  assert.deepEqual(h.writes().map(write => write.path), ['/api/companion/presentation']);
  assert.equal(h.state.rendered[0].modelUrl, '/models/first/outfit.model3.json');
  assert.equal(h.studio.prior, null);
});

test('native card activation keeps keyboard focus on its replacement without stealing focus during search or refresh', async t => {
  const h = await fixture(t);
  const previous = h.element('studio-models').children[1];
  previous.focus();
  await previous.click();
  const replacement = h.element('studio-models').children[1];
  assert.notEqual(replacement, previous);
  assert.equal(replacement.ownerDocument.activeElement, replacement);
  assert.equal(replacement.attributes['aria-pressed'], 'true');
  assert.equal(h.studio.selected.modelUrl, B);
  const search = h.element('studio-search');
  search.focus(); search.value = 'second'; await search.fire('input');
  assert.equal(search.ownerDocument.activeElement, search, 'filtering must leave keyboard input focused');
  assert.equal(h.element('studio-models').children.length, 1);
  const refresh = h.element('studio-refresh');
  refresh.focus(); await h.studio.refresh();
  assert.equal(refresh.ownerDocument.activeElement, refresh, 'inventory refresh must not focus a selected card');
  assert.equal(h.writes().length, 0); assert.equal(h.state.rendered.length, 0);
});

test('a successfully loaded different base retains guarded prior restoration for later draw or GPU failures', async t => {
  const h = await fixture(t);
  assert.equal((await h.studio.selectModel(B)).status, 'ready');
  assert.equal(h.element('studio-restore').hidden, false); assert.equal(h.studio.prior.modelUrl, A);
  assert.match(h.element('studio-status').textContent, /check the avatar canvas and rig diagnostics/);
  h.state.presentation.parameterMap = { angleX: 'NewerRigSetting' };
  await assert.rejects(h.studio.restorePrior(), /settings changed/);
  assert.equal(h.writes().length, 1, 'a successful resource load does not authorize overwriting later appearance edits');
});

for (const confirm of [false, true]) test(`incompatible outfit requires an explicit unequip decision: ${confirm ? 'approve' : 'cancel'}`, async t => {
  const h = await fixture(t, { confirm });
  h.state.equippedId = 'outfit'; h.state.presentation.modelUrl = '/models/first/outfit.model3.json';
  const result = await h.studio.selectModel(B);
  assert.equal(h.state.confirms.length, 1);
  assert.equal(result.status, confirm ? 'ready' : 'cancelled');
  assert.deepEqual(h.writes().map(write => write.path), confirm ? ['/api/wardrobe/equip', '/api/companion/presentation'] : []);
  assert.equal(h.state.equippedId, confirm ? null : 'outfit');
  if (confirm) assert.deepEqual(h.writes()[0].body, { profileId: 'companion-one', companionMode: 'study', variantId: null });
});

for (const failure of ['false', 'throw']) test(`saved render ${failure} offers explicit prior restoration with no automatic rollback write`, async t => {
  let fail = true;
  const h = await fixture(t, { render: async () => { if (fail && failure === 'throw') throw new Error('Synthetic decode failure'); return !fail; } });
  assert.equal((await h.studio.selectModel(B)).status, 'saved-render-failed');
  assert.equal(h.state.presentation.modelUrl, B); assert.equal(h.writes().length, 1);
  assert.equal(h.element('studio-restore').hidden, false); assert.match(h.element('studio-status').textContent, /Selection saved, but rendering failed/);
  fail = false;
  assert.equal((await h.studio.restorePrior()).status, 'ready');
  assert.equal(h.state.presentation.modelUrl, A); assert.equal(h.writes().length, 2);
  assert.deepEqual(Object.keys(h.writes()[1].body).sort(), ['companionMode', 'modelUrl', 'profileId']);
});

test('explicit prior restore refuses intervening voice/map changes and never writes a stale rollback', async t => {
  const h = await fixture(t, { render: async () => false });
  await h.studio.selectModel(B);
  h.state.presentation.voiceId = 'newer-voice'; h.state.presentation.parameterMap = { angleX: 'NewHead' };
  await assert.rejects(h.studio.restorePrior(), /settings changed/);
  assert.equal(h.writes().length, 1); assert.equal(h.state.presentation.modelUrl, B);
  assert.equal(h.state.presentation.voiceId, 'newer-voice');
});

test('explicitly clearing an override reports an empty workspace without a rendering success or failed-load recovery', async t => {
  const h = await fixture(t, { render: async () => false });
  const result = await h.studio.saveAdvanced({ ...h.state.context, modelUrl: null, voiceId: 'explicit-voice', parameterMap: {} });
  assert.equal(result.status, 'empty'); assert.equal(h.state.presentation.modelUrl, null);
  assert.equal(h.element('studio-status').dataset.status, 'empty');
  assert.match(h.element('studio-status').textContent, /No character is configured/);
  assert.doesNotMatch(h.element('studio-status').textContent, /loaded|failed/);
  assert.equal(h.studio.prior, null); assert.equal(h.element('studio-restore').hidden, true);
});

test('failed persistence leaves prior saved character intact and releases both external appearance controls', async t => {
  const h = await fixture(t, { request: async (url, request, fallback) => {
    if (request.method === 'POST' && url.pathname === '/api/companion/presentation') throw new Error('Synthetic write failure');
    return fallback();
  } });
  h.element('save-avatar-settings').disabled = true;
  await assert.rejects(h.studio.selectModel(B), /write failure/);
  assert.equal(h.state.presentation.modelUrl, A); assert.equal(h.state.rendered.length, 0);
  assert.equal(h.element('wardrobe-open').disabled, false); assert.equal(h.element('save-avatar-settings').disabled, true);
  assert.match(h.element('studio-status').textContent, /write failure/);
});

test('pending appearance writes lock cards, wardrobe and advanced save; changed context suppresses old completion', async t => {
  const saved = deferred(), reached = deferred();
  const h = await fixture(t, { request: async (url, request, fallback) => {
    if (request.method === 'POST') { reached.resolve(); return saved.promise; }
    return fallback();
  } });
  const pending = h.studio.selectModel(B); await reached.promise;
  assert.equal(h.element('wardrobe-open').disabled, true); assert.equal(h.element('save-avatar-settings').disabled, true);
  assert.ok(h.element('studio-models').children.every(card => card.disabled));
  h.state.context = { profileId: 'companion-two', companionMode: 'code' };
  h.state.presentation = { ...h.state.presentation, profileId: 'companion-two', modelUrl: A, baseModelUrl: A };
  h.studio.contextChanged();
  assert.equal(h.element('wardrobe-open').disabled, true, 'an obsolete in-flight write still owns its lock until it settles');
  saved.resolve({ ...h.state.presentation, profileId: 'companion-one', modelUrl: B, baseModelUrl: B });
  assert.equal((await pending).status, 'stale'); await settle();
  assert.equal(h.state.rendered.length, 0); assert.equal(h.element('wardrobe-open').disabled, false);
  assert.equal(h.studio.current, A); assert.equal(h.studio.prior, null);
});

test('an inventory refresh begun before a commit cannot overwrite its result or character cards', async t => {
  const inventory = deferred(); let delay = false;
  const h = await fixture(t, { request: async (url, request, fallback) => delay && url.pathname === '/api/appearance/models' ? inventory.promise : fallback() });
  delay = true;
  const refreshing = h.studio.refresh();
  assert.equal((await h.studio.selectModel(B)).status, 'ready');
  const status = h.element('studio-status').textContent;
  inventory.resolve({ models: [{ label: 'Old', modelUrl: A }] });
  assert.equal(await refreshing, false);
  assert.equal(h.element('studio-status').textContent, status); assert.equal(h.studio.models.length, 2); assert.equal(h.studio.current, B);
});

test('a different staged card invalidates selection validation still awaiting inventory', async t => {
  const inventory = deferred(); let delay = false;
  const h = await fixture(t, { request: async (url, request, fallback) => delay && url.pathname === '/api/appearance/models' ? inventory.promise : fallback() });
  delay = true;
  const pending = h.studio.selectModel('/models/third/third.model3.json');
  await h.element('studio-models').children[1].click();
  inventory.resolve({ models: [...h.state.models, { label: 'Third', modelUrl: '/models/third/third.model3.json' }] });
  assert.equal((await pending).status, 'stale'); assert.equal(h.writes().length, 0); assert.equal(h.studio.selected.modelUrl, B);
});

test('last-moment external appearance changes are detected before an otherwise model-only save', async t => {
  let reads = 0;
  const h = await fixture(t, { request: async (url, request, fallback, state) => {
    if (url.pathname === '/api/companion/presentation' && !request.method && ++reads === 3) state.presentation.voiceId = 'external-change';
    return fallback();
  } });
  await assert.rejects(h.studio.selectModel(B), /settings changed before/);
  assert.equal(h.writes().length, 0); assert.equal(h.state.presentation.voiceId, 'external-change');
});

for (const picker of ['cancel', 'error', 'unacknowledged']) test(`folder picker ${picker} keeps inventory; unacknowledged roots block use until recovery`, async t => {
  const h = await fixture(t, { desktop: true, chooseFolder: async () => {
    if (picker === 'error') throw new Error('Synthetic picker error');
    return picker === 'cancel' ? { canceled: true } : { applied: false };
  } });
  const models = clone(h.studio.models);
  assert.equal(await h.studio.chooseFolder(), false);
  assert.deepEqual(clone(h.studio.models), models); assert.equal(h.writes().length, 0);
  if (picker === 'unacknowledged') {
    assert.equal(h.element('studio-refresh').disabled, true); assert.equal(h.element('studio-folder').disabled, false);
    assert.equal(h.element('wardrobe-open').disabled, true); assert.equal(h.element('save-avatar-settings').disabled, true);
    await assert.rejects(h.studio.selectModel(B), /not been acknowledged/);
    h.window.gepettoDesktop.chooseModelDirectory = async () => ({ applied: true });
    assert.equal(await h.studio.chooseFolder(), true);
    assert.equal(h.element('studio-refresh').disabled, false); assert.equal(h.element('wardrobe-open').disabled, false);
  }
});

test('an acknowledged replacement clears old cards before refresh and preserves its actual refresh error', async t => {
  let fail = false;
  const h = await fixture(t, { desktop: true, chooseFolder: async () => { fail = true; return { applied: true }; },
    request: async (url, request, fallback) => { if (fail && url.pathname === '/api/appearance/models') throw new Error('New library unavailable'); return fallback(); },
  });
  assert.equal(await h.studio.chooseFolder(), false);
  assert.equal(h.studio.models.length, 0); assert.equal(h.studio.current, null); assert.equal(h.studio.selected, null);
  assert.equal(h.element('studio-models').children.length, 0); assert.match(h.element('studio-status').textContent, /New library unavailable/);
  assert.equal(h.element('studio-status').dataset.status, 'error');
});

test('runtime restart requirement blocks model writes and an older initial status cannot overwrite it', async t => {
  const initial = deferred();
  const h = await fixture(t, { desktop: true, getState: () => initial.promise,
    chooseRuntime: async () => ({ applied: false, restartRequired: true, runtime: { status: 'restart-required', message: 'Quit normally and reopen to use the prepared runtime.' } }),
  });
  assert.equal(await h.studio.locateRuntime(), false);
  initial.resolve({ runtime: { status: 'ready', message: 'Old runtime status' } }); await settle();
  assert.equal(h.element('runtime-badge').textContent, 'Restart required');
  assert.match(h.element('studio-status').textContent, /Quit normally and reopen/);
  await assert.rejects(h.studio.selectModel(B), /runtime changed/);
  await assert.rejects(h.studio.saveAdvanced({ ...h.state.context, modelUrl: B }), /runtime changed/);
  assert.equal(h.writes().length, 0);
});

test('catalog metadata uses text and only validated local image URLs; browser never calls desktop IPC', async t => {
  const h = await fixture(t);
  h.state.models = [
    { label: '<img src=x onerror=alert(1)>', modelUrl: A, thumbnailUrl: '/models/first/icon.png?thumbnail=1' },
    { label: 'Second', modelUrl: B, thumbnailUrl: 'https://remote.invalid/thumbnail.png?thumbnail=1' },
    { label: 'Remote model', modelUrl: 'https://remote.invalid/model.model3.json' },
    { label: 'Traversal', modelUrl: '/models/%2e%2e/private.model3.json' },
  ];
  await h.studio.refresh();
  const cards = h.element('studio-models').children;
  assert.equal(cards.length, 2); assert.match(cards[0].children[1].textContent, /^<img/);
  assert.equal(cards[0].children[0].children[0].src, '/models/first/icon.png?thumbnail=1');
  assert.equal(cards[1].children[0].children.length, 0);
  for (const value of ['https://remote/icon.png?thumbnail=1', '/models/../icon.png?thumbnail=1', '/models/%252e%252e/icon.png?thumbnail=1', '/models/a/texture.png?thumbnail=1', '/models/a/icon.png?thumbnail=1#x']) assert.equal(h.exports.localThumbnail(value), false);
  assert.equal(await h.studio.chooseFolder(), false); assert.equal(await h.studio.locateRuntime(), false);
  assert.equal(h.state.pickerCalls + h.state.runtimeCalls, 0);
});

test('validation errors are visible even when the Use event catches rejection, and busy speech is untouched', async t => {
  const h = await fixture(t);
  await assert.rejects(h.studio.selectModel('/models/missing/missing.model3.json'), /current authorized library/);
  assert.match(h.element('studio-status').textContent, /current authorized library/);
  h.state.idle = false;
  assert.equal((await h.studio.selectModel(B)).status, 'cancelled');
  assert.equal(h.writes().length, 0); assert.equal(h.state.rendered.length, 0); assert.equal(h.state.before, 0);
  assert.match(h.element('studio-status').textContent, /Finish or interrupt/);
});
