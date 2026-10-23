const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');

function setEnv(t, changes) {
  for (const [key, value] of Object.entries(changes)) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
}

test('desktop native runtime starts without cloud keys or optional hardware packages and never records implicitly', async t => {
  setEnv(t, {
    GEPETTO_DESKTOP: '1', OPENAI_API_KEY: undefined, TYPECAST_API_KEY: undefined,
    ROBOT_BODY_BACKEND: 'native', OBS_PASSWORD: 'test-only-obs-password',
  });
  const Module = require('node:module');
  const childProcess = require('node:child_process');
  const originalLoad = Module._load;
  const originalExecFile = childProcess.execFile;
  const optionalLoads = [], externalTools = [];
  Module._load = function (name, ...args) {
    if (['serialport', '@serialport/parser-readline', 'active-win'].includes(name)) {
      optionalLoads.push(name);
      throw new Error('Optional package intentionally absent in this test.');
    }
    return Reflect.apply(originalLoad, this, [name, ...args]);
  };
  // Install before importing runtime modules so even a regression cannot start
  // a real microphone recorder or optional local speech process during tests.
  childProcess.execFile = function (command, ...args) {
    externalTools.push(command);
    args.at(-1)(new Error('External tools are disabled in the desktop runtime test.'));
  };
  t.after(() => { Module._load = originalLoad; childProcess.execFile = originalExecFile; });

  const { AetherialApp } = require('../dist/index/AetherialApp');
  const { MicWhisper } = require('../dist/stt/MicWhisper');
  const { ObsVision } = require('../dist/module/ObsVision');
  let connections = 0;
  t.mock.method(ObsVision.prototype, 'connect', async () => { connections++; });
  const app = new AetherialApp();
  try {
    await app.init();
    assert.deepEqual(app.avatar.current, { activity: 'idle', emotion: 'neutral' });
    assert.equal(await new MicWhisper().listenAndTranscribe(), '');
    assert.deepEqual(optionalLoads, [], 'native startup must not load optional device packages');
    assert.deepEqual(externalTools, [], 'missing credentials must not start recording or speech tools');
    assert.equal(connections, 0, 'runtime initialization must not connect to OBS before consent');
  } finally { await app.shutdown(); }
});

test('desktop status reports optional integrations without executing tools or probing services', async t => {
  setEnv(t, { GEPETTO_DESKTOP: '1', OPENAI_API_KEY: undefined, TYPECAST_API_KEY: undefined, OPENCLAW_HEALTH_URL: 'https://never-contact.invalid' });
  const { SystemHealthService } = require('../dist/module/SystemHealthService');
  const service = new SystemHealthService();
  const forbidden = () => { assert.fail('Desktop status must not run external probes.'); };
  t.mock.method(service, 'checkCommand', forbidden);
  t.mock.method(service, 'checkTcpPort', forbidden);
  t.mock.method(service, 'checkOpenClaw', forbidden);
  const status = await service.check(true);
  assert.equal(status.llm, 'offline');
  assert.equal(status.ttsPrimary, 'offline');
  assert.equal(status.webGui, 'online');
  for (const key of ['ttsBackup', 'obsVision', 'vtubeStudio', 'microphone', 'openClaw']) assert.equal(status[key], 'unknown', key);
});

test('desktop OBS connection and screen requests require explicit screen consent', async t => {
  setEnv(t, { GEPETTO_DESKTOP: '1', OBS_PASSWORD: 'test-only-obs-password' });
  const { ObsVision } = require('../dist/module/ObsVision');
  const { DEFAULT_CONSENT, ConsentError } = require('../dist/privacy/ConsentState');
  const vision = new ObsVision();
  let connections = 0, captures = 0;
  t.mock.method(vision.obs, 'connect', async () => { connections++; return {}; });
  t.mock.method(vision.obs, 'call', async name => {
    assert.equal(name, 'GetSourceScreenshot'); captures++;
    return { imageData: 'data:image/png;base64,dGVzdA==' };
  });
  t.mock.method(vision.obs, 'disconnect', async () => {});
  await vision.init();
  assert.equal(connections, 0);
  await assert.rejects(vision.captureScreen(), ConsentError);
  await assert.rejects(vision.captureScreen(DEFAULT_CONSENT), ConsentError);
  assert.equal(connections, 0);
  assert.equal(captures, 0);
  assert.equal(await vision.captureScreen({ ...DEFAULT_CONSENT, screen: true }), 'data:image/png;base64,dGVzdA==');
  assert.equal(connections, 1);
  assert.equal(captures, 1);
  await vision.free();
});

test('optional local voice passes literal speech as arguments and writes outside packaged resources', async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'gepetto-desktop-voice-'));
  setEnv(t, { GEPETTO_DESKTOP: '1', GEPETTO_DATA_DIR: path.join(directory, 'userData'), GEPETTO_RESOURCE_DIR: path.join(directory, 'resources') });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const childProcess = require('node:child_process');
  const originalExecFile = childProcess.execFile;
  const modulePath = require.resolve('../dist/tts/TtsCoqui');
  const previousModule = require.cache[modulePath];
  let invocation;
  childProcess.execFile = function (file, args, options, callback) {
    invocation = { file, args, options }; callback(null, '', '');
  };
  delete require.cache[modulePath];
  t.after(() => {
    childProcess.execFile = originalExecFile;
    if (previousModule) require.cache[modulePath] = previousModule; else delete require.cache[modulePath];
  });
  const { TtsCoqui } = require('../dist/tts/TtsCoqui');
  const speech = 'Literal "quotes" & $(never execute) `text`';
  await new TtsCoqui().generate(speech);
  assert.equal(invocation.file, 'tts');
  assert.equal(invocation.args[invocation.args.indexOf('--text') + 1], speech);
  assert.equal(invocation.args[invocation.args.indexOf('--out_path') + 1], path.join(directory, 'userData', 'audio', 'eve_voice_local.wav'));
  assert.equal(invocation.options.shell, undefined);
  assert.equal(invocation.options.windowsHide, true);
  assert.equal((await fs.stat(path.join(directory, 'userData', 'audio'))).isDirectory(), true);
  await assert.rejects(fs.stat(path.join(directory, 'resources')), { code: 'ENOENT' });
});
