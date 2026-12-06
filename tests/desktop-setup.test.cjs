'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');

const DEFAULT_CONSENT = { microphone: false, camera: false, screen: false, memory: false, study: false, localFirst: true };

async function fixture(options = {}) {
  class Element {
    constructor(id) { this.id = id; this.value = ''; this.textContent = ''; this.checked = false; this.hidden = false; this.disabled = false; this.open = false; this.dataset = {}; this.listeners = new Map(); this.clicks = 0; }
    set innerHTML(_value) { assert.fail('Desktop setup must display metadata as plain text.'); }
    addEventListener(name, listener) { if (!this.listeners.has(name)) this.listeners.set(name, []); this.listeners.get(name).push(listener); }
    async fire(name) { for (const listener of this.listeners.get(name) || []) await listener({ preventDefault() {} }); }
    click() { this.clicks++; return this.fire('click'); }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const ids = ['desktop-setup', 'desktop-setup-open', 'desktop-save-status', 'desktop-credential-status', 'desktop-asset-status',
    'setup-runtime-command', 'setup-companion-mode', 'companion-mode', 'setup-memory', 'setup-cloud', 'setup-models', 'setup-runtime',
    'setup-studio', 'setup-import', 'setup-finish', 'setup-openai', 'setup-typecast', 'setup-companion', 'studio-status'];
  const elements = new Map(ids.map(id => [id, new Element(id)]));
  const element = id => { assert.ok(elements.has(id), `Unexpected desktop control: ${id}`); return elements.get(id); };
  // Deliberately omit the removed setup-model URL/dropdown. Onboarding must
  // finish without a model path and use the same Appearance Studio instance.
  element('companion-mode').value = 'productivity';
  element('setup-companion').value = 'keep';
  const privacy = Object.keys(DEFAULT_CONSENT).map(key => { const input = new Element(`privacy-${key}`); input.dataset.privacy = key; return input; });
  const avatarLauncher = new Element('existing-avatar-launcher');
  const document = {
    getElementById: element,
    querySelectorAll: selector => { assert.equal(selector, '[data-privacy]'); return privacy; },
    querySelector: selector => { assert.equal(selector, '[data-open-panel="avatar"]'); return avatarLauncher; },
  };
  const consent = { ...DEFAULT_CONSENT };
  const records = { requests: [], modes: [], credentials: [], createCompanion: 0, reloadProfile: 0, reloadPresentation: 0, chooseFolder: 0, locateRuntime: 0, refreshRuntime: 0 };
  let settings = { complete: options.complete !== false, companionMode: 'productivity', consent: { ...consent } };
  let runtime = { status: 'setup-needed', message: 'Choose a prepared runtime.' };
  const desktop = {
    getState: async () => ({ credentials: { openai: false, typecast: false }, runtime }),
    saveCredentials: async value => { records.credentials.push(value); return { restartRequired: false }; },
    chooseModelDirectory: async () => assert.fail('Setup must delegate folder selection through Appearance Studio.'),
    chooseRuntimeDirectory: async () => assert.fail('Setup must delegate runtime selection through Appearance Studio.'),
    chooseMigrationDirectory: async () => assert.fail('Asset actions must not import user data.'),
  };
  const appearance = {
    async chooseFolder() { assert.equal(this, appearance); records.chooseFolder++; element('studio-status').textContent = options.status || 'Folder selection cancelled.'; return options.result ?? false; },
    async locateRuntime() { assert.equal(this, appearance); records.locateRuntime++; element('studio-status').textContent = options.status || 'Runtime selection cancelled.'; return options.result ?? false; },
    async refreshRuntime() { assert.equal(this, appearance); records.refreshRuntime++; },
    async refresh() { assert.fail('Folder buttons must not independently replace or reload the shared library.'); },
  };
  const controls = {
    appearance: options.withoutAppearance ? null : appearance,
    getConsent: () => ({ ...consent }),
    setActiveMode: mode => { records.modes.push(mode); element('companion-mode').value = mode; },
    isIdle: () => true,
    createCompanion: async () => { records.createCompanion++; },
    reloadProfile: async () => { records.reloadProfile++; },
    reloadPresentation: async () => { records.reloadPresentation++; },
  };
  const window = { gepettoDesktop: desktop };
  const context = vm.createContext({ window, document, fetch: async (url, request = {}) => {
    assert.equal(url, '/api/desktop/settings', 'onboarding must not call cloud or asset endpoints itself');
    const body = request.body ? JSON.parse(request.body) : undefined;
    records.requests.push({ url, method: request.method || 'GET', body });
    if (request.method === 'POST') settings = { ...settings, ...body };
    return { ok: true, json: async () => structuredClone(settings) };
  } });
  vm.runInContext(await fs.readFile(path.join(__dirname, '../source/web/public/desktop-setup.js'), 'utf8'), context);
  await window.CompanionDesktop.initialize(controls);
  await new Promise(resolve => setImmediate(resolve));
  return { element, records, controls, appearance, consent, privacy, avatarLauncher, setRuntime: value => { runtime = value; }, saved: () => settings };
}

test('desktop setup model/runtime controls delegate to the same Appearance Studio instance without direct picker calls', async () => {
  const view = await fixture();
  await view.element('setup-models').click();
  await view.element('setup-runtime').click();
  assert.equal(view.records.chooseFolder, 1);
  assert.equal(view.records.locateRuntime, 1);
  assert.equal(view.records.refreshRuntime, 2);
  assert.equal(view.records.reloadPresentation, 0);
  assert.equal(view.controls.appearance, view.appearance);
});

for (const scenario of [
  { name: 'cancelled model selection', button: 'setup-models', result: false, status: 'Folder selection cancelled.' },
  { name: 'unacknowledged model-root change', button: 'setup-models', result: false, status: 'Folder saved; restart before selecting a character.' },
  { name: 'raw SDK selected', button: 'setup-runtime', result: false, status: 'SDK setup is needed; authorization unchanged.' },
  { name: 'runtime saved for next launch', button: 'setup-runtime', result: false, status: 'Restart required. Current runtime stays active.' },
  { name: 'cancelled runtime selection', button: 'setup-runtime', result: false, status: 'Runtime selection cancelled.' },
]) {
  test(`${scenario.name} never reloads presentation or changes identity, credentials or consent`, async () => {
    const view = await fixture(scenario);
    const beforeConsent = structuredClone(view.consent);
    const beforePrivacy = view.privacy.map(input => [input.dataset.privacy, input.checked]);
    const beforeRequests = structuredClone(view.records.requests);
    await view.element(scenario.button).click();
    assert.equal(view.element('desktop-save-status').textContent, scenario.status);
    assert.equal(view.records.reloadPresentation, 0);
    assert.equal(view.records.reloadProfile, 0);
    assert.equal(view.records.createCompanion, 0);
    assert.deepEqual(view.records.credentials, []);
    assert.deepEqual(view.records.requests, beforeRequests, 'asset selection writes no onboarding settings');
    assert.deepEqual(view.consent, beforeConsent);
    assert.deepEqual(view.privacy.map(input => [input.dataset.privacy, input.checked]), beforePrivacy);
    assert.deepEqual(view.records.modes, ['productivity']);
  });
}

test('desktop setup completes a changed starting mode with no model path and no new consent or credentials', async () => {
  const view = await fixture();
  await view.element('desktop-setup-open').click();
  await new Promise(resolve => setImmediate(resolve));
  view.element('setup-companion-mode').value = 'study';
  await view.element('setup-finish').click();
  const writes = view.records.requests.filter(request => request.method === 'POST');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].body, { complete: true, companionMode: 'study', consent: DEFAULT_CONSENT });
  assert.deepEqual(view.records.modes, ['productivity', 'study']);
  assert.equal(view.records.reloadPresentation, 1);
  assert.equal(view.records.createCompanion, 0);
  assert.deepEqual(view.records.credentials, []);
  assert.equal(view.element('desktop-setup').open, false);
  assert.equal(view.element('setup-finish').disabled, false);
});

test('Open Appearance Studio dismisses setup and uses the existing avatar-panel launcher', async () => {
  const view = await fixture();
  view.element('desktop-setup').showModal();
  await view.element('setup-studio').click();
  assert.equal(view.element('desktop-setup').open, false);
  assert.equal(view.avatarLauncher.clicks, 1);
  assert.equal(view.records.reloadPresentation, 0);
  assert.equal(view.records.chooseFolder, 0);
  assert.equal(view.records.locateRuntime, 0);
  assert.equal(view.controls.appearance, view.appearance);
});

test('runtime diagnostics and conditional setup commands are displayed as literal text', async () => {
  const view = await fixture();
  const message = '<img src=x onerror="neverExecute()"> Read and accept the SDK terms before setup.';
  const command = "npm run setup:live2d -- --sdk 'C:/SDK''s $(literal)' --accept-sdk-license";
  view.setRuntime({ status: 'setup-needed', message, setupCommand: command });
  await view.element('desktop-setup-open').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.element('desktop-asset-status').textContent, message);
  assert.equal(view.element('setup-runtime-command').textContent, command);
  assert.equal(view.element('setup-runtime-command').hidden, false);
  view.setRuntime({ status: 'ready', message: 'File readiness is not proof of rendering.' });
  await view.element('setup-runtime').click();
  assert.equal(view.element('setup-runtime-command').textContent, '');
  assert.equal(view.element('setup-runtime-command').hidden, true);
  assert.deepEqual(view.records.credentials, []);
});

test('an unavailable shared studio produces an actionable message without invoking another picker', async () => {
  const view = await fixture({ withoutAppearance: true });
  await view.element('setup-models').click();
  assert.match(view.element('desktop-save-status').textContent, /Appearance Studio is still loading/);
  assert.equal(view.records.reloadPresentation, 0);
  assert.deepEqual(view.records.credentials, []);
});
