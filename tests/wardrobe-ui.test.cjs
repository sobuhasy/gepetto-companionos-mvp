const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CompanionWardrobe, localPreviewImage } = require('../source/web/public/wardrobe');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(hooks = {}) {
  const document = { createElement: tag => new Element(tag) };
  class Element {
    constructor(tag, id) {
      this.tagName = tag; this.id = id; this.ownerDocument = document;
      this.children = []; this.dataset = {}; this.attributes = {}; this.listeners = new Map();
      this.textContent = ''; this.disabled = false; this.open = false;
    }
    set innerHTML(_value) { throw new Error('Wardrobe content must use safe DOM construction.'); }
    appendChild(child) { this.children.push(child); return child; }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, listener) { if (!this.listeners.has(name)) this.listeners.set(name, []); this.listeners.get(name).push(listener); }
    removeEventListener(name, listener) { this.listeners.set(name, (this.listeners.get(name) || []).filter(item => item !== listener)); }
    fire(name) { for (const listener of this.listeners.get(name) || []) listener({ preventDefault() {} }); }
    querySelector(selector) { return walk(this).find(element => element.id === selector.slice(1)) || null; }
    showModal() { this.open = true; }
    close() { this.open = false; this.fire('close'); }
  }
  function walk(element) { return [element, ...element.children.flatMap(walk)]; }
  const panel = new Element('dialog', 'wardrobe-panel');
  for (const id of ['wardrobe-close', 'wardrobe-status', 'wardrobe-items', 'wardrobe-current']) panel.appendChild(new Element(id === 'wardrobe-close' ? 'button' : 'div', id));
  const button = new Element('button', 'wardrobe-open');
  const requests = [], previews = [], errors = [];
  let restores = 0, equips = 0;
  let context = { profileId: 'companion-one', companionMode: 'study' };
  const companion = Object.freeze({ personality: 'same person', voice: 'same voice', memory: 'same memories', chat: 'same conversation', activeMode: 'study', audioOwner: 'same playback' });
  const items = ['a', 'b'].map(id => ({ id, name: `Outfit ${id}`, modelUrl: `/models/rig/${id}/avatar.model3.json`,
    author: { name: 'Authorized Artist', url: 'https://artist.example' },
    license: { name: 'Internal demonstration license', url: 'https://license.example', verified: true },
    preview: { image: `/models/rig/${id}/preview.png`, alt: `${id} preview` }, available: true }));
  items.push({ ...items[0], id: 'missing', name: 'Missing outfit', available: false, reason: 'Model files are missing.' });
  items.push({ ...items[0], id: 'unverified', name: 'Unreviewed outfit', license: { name: 'Pending', verified: false } });
  const catalog = { equippedId: null, currentName: 'Base model', items };
  function baseRequest(url, options = {}) {
    if (url.startsWith('/api/wardrobe?')) return structuredClone(catalog);
    const body = JSON.parse(options.body);
    const item = items.find(entry => entry.id === body.variantId);
    if (url === '/api/wardrobe/equip') {
      catalog.equippedId = body.variantId;
      catalog.currentName = item?.name || 'Base model';
    }
    return { presentation: { profileId: body.profileId, modelUrl: item?.modelUrl || '/models/base/avatar.model3.json', voiceId: 'same voice', parameterMap: {}, backend: 'native' } };
  }
  const wardrobe = new CompanionWardrobe({
    button, panel,
    getContext: () => ({ ...context }),
    fetchJson: async (url, options = {}) => {
      requests.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      return hooks.fetch ? hooks.fetch(url, options, baseRequest) : baseRequest(url, options);
    },
    preview: async presentation => { previews.push(presentation); return hooks.preview ? hooks.preview(presentation) : true; },
    restore: async () => { restores++; if (hooks.restore) return hooks.restore(); },
    equip: async () => { equips++; },
    onError: error => errors.push(error),
  });
  return {
    wardrobe, panel, button, requests, previews, errors, companion, catalog, items,
    counts: () => ({ restores, equips }),
    setContext: value => { context = { ...context, ...value }; },
    action: (action, id) => walk(panel).find(element => element.dataset.wardrobeAction === action && element.dataset.variantId === (id || '')),
    elements: () => walk(panel), text: () => walk(panel).map(element => element.textContent).join(' '),
    equipRequests: () => requests.filter(request => request.url === '/api/wardrobe/equip'),
  };
}

test('wardrobe requires a successful preview before local equip and preserves companion state', async () => {
  const view = fixture();
  const before = structuredClone(view.companion);
  await view.wardrobe.open();
  assert.equal(view.panel.open, true);
  assert.equal(view.action('equip', 'a').disabled, true);
  assert.equal(await view.wardrobe.equipVariant('a'), false);
  assert.equal(view.equipRequests().length, 0);
  assert.equal(await view.wardrobe.previewVariant('a'), true);
  assert.equal(view.action('equip', 'a').disabled, false);
  assert.equal(await view.wardrobe.equipVariant('a'), true);
  assert.deepEqual(view.equipRequests()[0].body, { variantId: 'a', profileId: 'companion-one', companionMode: 'study' });
  assert.equal(view.catalog.equippedId, 'a');
  assert.equal(view.counts().equips, 1);
  assert.deepEqual(view.companion, before);
  assert.ok(view.requests.every(request => request.url.startsWith('/api/wardrobe')), 'wardrobe never makes a cloud request');
  assert.match(view.text(), /Authorized Artist/);
  assert.match(view.text(), /Internal demonstration license/);
  await view.wardrobe.close();
  assert.equal(view.counts().restores, 0, 'equipped appearance remains after dismissal');
});

for (const failure of ['returns-false', 'throws']) {
  test(`failed renderer preview rolls back and can never equip: ${failure}`, async () => {
    const view = fixture({ preview: async () => { if (failure === 'throws') throw new Error('Invalid local model.'); return false; } });
    await view.wardrobe.open();
    assert.equal(await view.wardrobe.previewVariant('a'), false);
    assert.equal(view.counts().restores, 1);
    assert.equal(await view.wardrobe.equipVariant('a'), false);
    assert.equal(view.equipRequests().length, 0);
    assert.equal(view.action('equip', 'a').disabled, true);
    assert.equal(view.errors.length, 1);
    await view.wardrobe.close();
    assert.equal(view.counts().restores, 1, 'failed preview is already rolled back');
  });
}

test('closing an unequipped preview restores the saved appearance and original button state', async () => {
  const view = fixture();
  await view.wardrobe.open();
  await view.wardrobe.previewVariant('b');
  await view.wardrobe.close();
  assert.equal(view.panel.open, false);
  assert.equal(view.button.attributes['aria-expanded'], 'false');
  assert.equal(view.counts().restores, 1);
  assert.equal(view.equipRequests().length, 0);
  await view.wardrobe.close();
  assert.equal(view.counts().restores, 1);
});

test('late preview responses cannot replace a newer variant or become equippable', async () => {
  const first = deferred();
  const view = fixture({ fetch: (url, options, next) => {
    if (url === '/api/wardrobe/preview' && JSON.parse(options.body).variantId === 'a') return first.promise;
    return next(url, options);
  } });
  await view.wardrobe.open();
  const old = view.wardrobe.previewVariant('a');
  assert.equal(await view.wardrobe.previewVariant('b'), true);
  first.resolve({ presentation: { modelUrl: '/models/rig/a/avatar.model3.json' } });
  assert.equal(await old, false);
  assert.deepEqual(view.previews.map(presentation => presentation.modelUrl), ['/models/rig/b/avatar.model3.json']);
  assert.equal(await view.wardrobe.equipVariant('a'), false);
  assert.equal(await view.wardrobe.equipVariant('b'), true);
  assert.equal(view.equipRequests().length, 1);
});

test('a profile or mode change invalidates pending previews without restoring over the new context', async () => {
  const rendering = deferred();
  const started = deferred();
  const view = fixture({ preview: () => { started.resolve(); return rendering.promise; } });
  await view.wardrobe.open();
  const preview = view.wardrobe.previewVariant('a');
  await started.promise;
  view.setContext({ profileId: 'companion-two', companionMode: 'creative' });
  assert.equal(view.wardrobe.contextChanged(), true);
  assert.equal(view.panel.open, false);
  rendering.resolve(true);
  assert.equal(await preview, false);
  assert.equal(await view.wardrobe.equipVariant('a'), false);
  assert.deepEqual(view.counts(), { restores: 0, equips: 0 });
  assert.equal(view.equipRequests().length, 0);
});

test('same-context presentation refresh keeps a valid preview and original restore clears only the outfit', async () => {
  const view = fixture();
  await view.wardrobe.open();
  await view.wardrobe.previewVariant('a');
  assert.equal(view.wardrobe.contextChanged(), false);
  assert.equal(await view.wardrobe.equipVariant('a'), true);
  assert.equal(await view.wardrobe.equipVariant(null), true);
  assert.equal(view.catalog.equippedId, null);
  assert.deepEqual(view.equipRequests().map(request => request.body.variantId), ['a', null]);
  assert.deepEqual(view.counts(), { restores: 1, equips: 1 });
});

test('close during rendering never performs a stale restore after a later context change', async () => {
  const rendering = deferred();
  const started = deferred();
  const view = fixture({ preview: () => { started.resolve(); return rendering.promise; } });
  await view.wardrobe.open();
  const preview = view.wardrobe.previewVariant('a');
  await started.promise;
  const closing = view.wardrobe.close();
  view.setContext({ companionMode: 'creative' });
  view.wardrobe.contextChanged();
  rendering.resolve(true);
  await Promise.all([preview, closing]);
  assert.equal(view.counts().restores, 1, 'only the immediate close restoration ran before the context changed');
  assert.equal(view.equipRequests().length, 0);
});

for (const clearing of [false, true]) {
  test(`close waits for an outfit write before restoring the saved result: ${clearing ? 'clear base' : 'equip preview'}`, async () => {
    const persistence = deferred();
    let completeWrite;
    const restoredSelections = [];
    const view = fixture({
      fetch: (url, options, next) => {
        if (url === '/api/wardrobe/equip') {
          completeWrite = () => persistence.resolve(next(url, options));
          return persistence.promise;
        }
        return next(url, options);
      },
      restore: () => { restoredSelections.push(view.catalog.equippedId); },
    });
    if (clearing) { view.catalog.equippedId = 'a'; view.catalog.currentName = 'Outfit a'; }
    await view.wardrobe.open();
    if (!clearing) await view.wardrobe.previewVariant('b');
    const equipping = view.wardrobe.equipVariant(clearing ? null : 'b');
    const closing = view.wardrobe.close();
    assert.equal(view.panel.open, false, 'dialog dismisses immediately');
    assert.equal(view.counts().restores, 0, 'restoration must not read data before the write commits');
    completeWrite();
    await Promise.all([equipping, closing]);
    assert.deepEqual(restoredSelections, [clearing ? null : 'b']);
    assert.equal(view.counts().equips, 0, 'the closed action cannot re-enter the UI callback');
  });
}

test('a context change during a dismissed equip never restores the old context after persistence settles', async () => {
  const persistence = deferred();
  let completeWrite;
  const view = fixture({ fetch: (url, options, next) => {
    if (url === '/api/wardrobe/equip') { completeWrite = () => persistence.resolve(next(url, options)); return persistence.promise; }
    return next(url, options);
  } });
  await view.wardrobe.open();
  await view.wardrobe.previewVariant('a');
  const equipping = view.wardrobe.equipVariant('a');
  const closing = view.wardrobe.close();
  view.setContext({ companionMode: 'creative' });
  view.wardrobe.contextChanged();
  completeWrite();
  await Promise.all([equipping, closing]);
  assert.deepEqual(view.counts(), { restores: 0, equips: 0 });
});

test('unavailable outfits and unverified licenses are disabled; model metadata is plain text', async () => {
  const view = fixture();
  view.items[0].name = '<img src=x onerror=alert(1)>';
  view.items[0].preview.image = 'https://remote.invalid/preview.png';
  await view.wardrobe.open();
  for (const id of ['missing', 'unverified']) {
    assert.equal(view.action('preview', id).disabled, true);
    assert.equal(await view.wardrobe.previewVariant(id), false);
  }
  assert.match(view.text(), /<img src=x onerror=alert\(1\)>/);
  assert.equal(view.elements().filter(element => element.tagName === 'img' && element.src?.startsWith('https:')).length, 0);
  assert.equal(view.previews.length, 0);
});

test('wardrobe thumbnails stay within the authorized local model URL tree', () => {
  assert.equal(localPreviewImage('/models/My%20Companion/preview.png'), '/models/My%20Companion/preview.png');
  for (const value of ['https://remote.invalid/a.png', '//remote.invalid/a.png', '/models/../a.png', '/models/%2e%2e/a.png', '/models/a%5cb.png', '/models/a%252fb.png', '/models/a.png?x', '/models/a.png#x', '/models/a.svg', 'data:image/png;base64,x', '/models/a/./b.png']) {
    assert.equal(localPreviewImage(value), null, value);
  }
});
