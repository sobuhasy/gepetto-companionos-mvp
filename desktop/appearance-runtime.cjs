'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

const SDK_SOURCE = 'https://www.live2d.com/en/sdk/download/web/';
const MAX_TREE_ENTRIES = 512;
const MAX_SCRIPT_BYTES = 32 * 1024 * 1024;
const READY_MESSAGE = 'Prepared runtime files, hashes and license notices are present. File readiness is not proof of rendering or license rights. ';

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

async function localFile(root, relative, limit) {
  if (!relative || path.isAbsolute(relative) || /[\\:\0]/.test(relative) || relative.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid runtime file path.');
  const file = path.resolve(root, relative);
  const actual = await fs.realpath(file);
  const info = await fs.lstat(file);
  if (!inside(root, actual) || info.isSymbolicLink() || !info.isFile() || info.size === 0 || info.size > limit) throw new Error('Invalid or oversized runtime file.');
  return { file: actual, info };
}

async function readBounded(root, relative, limit) {
  const { file } = await localFile(root, relative, limit);
  const handle = await fs.open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size === 0 || info.size > limit) throw new Error('Invalid or oversized runtime file.');
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > limit || length !== info.size) throw new Error('Runtime file changed during inspection.');
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}

async function filesUnder(root, relative, budget) {
  const output = [];
  async function visit(parts, depth) {
    if (depth > 6) throw new Error('Runtime folder exceeds inspection limits.');
    const directory = path.resolve(root, ...parts);
    const actual = await fs.realpath(directory);
    const info = await fs.lstat(directory);
    if (!inside(root, actual) || info.isSymbolicLink() || !info.isDirectory()) throw new Error('Runtime folder escapes its authorized root.');
    const entries = await fs.opendir(directory);
    for await (const entry of entries) {
      if (++budget.count > MAX_TREE_ENTRIES) throw new Error('Runtime folder exceeds inspection limits.');
      if (entry.isSymbolicLink()) throw new Error('Linked runtime files are unsupported.');
      const next = [...parts, entry.name];
      if (entry.isDirectory()) await visit(next, depth + 1);
      else if (entry.isFile()) output.push(next.join('/'));
    }
  }
  await visit(relative.split('/'), 0);
  return output;
}

function quotedPowerShell(value) { return `'${value.replace(/'/g, "''")}'`; }

async function inspectInventory(root, files, kind) {
  if (files === undefined) return false; // Older setup manifests have no inventory.
  if (!Array.isArray(files) || files.length > MAX_TREE_ENTRIES || new Set(files).size !== files.length) throw new Error('Invalid runtime file inventory.');
  if (kind === 'runtime' && !files.includes('live2dcubismcore.min.js')) throw new Error('Core script is absent from the runtime inventory.');
  for (const file of files) {
    if (typeof file !== 'string' || file.length > 1024 || /[\u0000-\u001f]/.test(file)
      || (kind === 'runtime' ? !/\.(?:js|wasm|data|mem)$/i.test(file) : !file.startsWith('shaders/'))) throw new Error('Invalid runtime inventory path.');
    await localFile(root, file, kind === 'runtime' ? 128 * 1024 * 1024 : 2 * 1024 * 1024);
  }
  return true;
}

async function inspectRuntimeDirectory(directory) {
  if (!directory) return { status: 'setup-needed', message: 'Choose a prepared local Cubism runtime folder. No SDK or model is downloaded automatically.' };
  try {
    const root = await fs.realpath(directory);
    if (!(await fs.stat(root)).isDirectory()) throw new Error('Choose a directory.');
    // Detect an extracted SDK using file metadata only. Never copy or execute it.
    let rawSdk = false;
    try {
      await localFile(root, 'Core/live2dcubismcore.min.js', MAX_SCRIPT_BYTES);
      await localFile(root, 'Framework/src/live2dcubismframework.ts', MAX_SCRIPT_BYTES);
      rawSdk = true;
    } catch { /* Continue with prepared-runtime validation. */ }
    if (rawSdk) return {
      status: 'setup-needed',
      message: 'This is an extracted SDK, not a prepared runtime. After reviewing and accepting the applicable SDK terms, run the command below from the source checkout, then choose its generated source/web/public/live2d folder. Existing runtime authorization is unchanged.',
      setupCommand: `npm run setup:live2d -- --sdk ${quotedPowerShell(root)} --accept-sdk-license`,
    };
    const manifest = JSON.parse((await readBounded(root, 'installation.json', 32 * 1024)).toString('utf8'));
    if (!manifest || manifest.schemaVersion !== 1 || manifest.source !== SDK_SOURCE || manifest.licenseNotices !== 'licenses/' || typeof manifest.externalShaders !== 'boolean'
      || !/^[a-f0-9]{64}$/.test(manifest.coreSha256) || !/^[a-f0-9]{64}$/.test(manifest.frameworkSha256)) throw new Error('Invalid installation metadata.');
    const core = await readBounded(root, 'live2dcubismcore.min.js', MAX_SCRIPT_BYTES);
    const framework = await readBounded(root, 'cubism-framework.js', MAX_SCRIPT_BYTES);
    const digest = value => createHash('sha256').update(value).digest('hex');
    if (digest(core) !== manifest.coreSha256 || digest(framework) !== manifest.frameworkSha256) throw new Error('Runtime hash mismatch.');
    const budget = { count: 0 };
    for (const group of ['SDK', 'Core', 'Framework']) {
      const files = await filesUnder(root, `licenses/${group}`, budget);
      const licenses = files.filter(file => /licen[cs]e/i.test(path.basename(file)));
      if (!licenses.length) throw new Error('Required SDK license notice is missing.');
      for (const file of files) await localFile(root, file, 2 * 1024 * 1024);
    }
    // Inventories describe files actually copied by setup. Arbitrary code
    // strings (including unused Emscripten filenames) are not dependencies.
    const runtimeInventory = await inspectInventory(root, manifest.runtimeFiles, 'runtime');
    const shaderInventory = await inspectInventory(root, manifest.shaderFiles, 'shader');
    if (shaderInventory && Boolean(manifest.shaderFiles.length) !== manifest.externalShaders) throw new Error('Shader inventory does not match installation metadata.');
    if (manifest.externalShaders) {
      const files = await filesUnder(root, 'shaders', budget);
      if (!files.some(file => /\.vert$/i.test(file)) || !files.some(file => /\.frag$/i.test(file))) throw new Error('External shader files are missing.');
      for (const file of files) await localFile(root, file, 2 * 1024 * 1024);
    }
    const qualification = runtimeInventory && shaderInventory
      ? 'Declared runtime and shader files are present. Inventories describe copied files, not proof of every dependency or compatibility; runtime verification is still required.'
      : 'Legacy installation metadata does not inventory every Core companion or shader; completeness still needs runtime verification.';
    return { status: 'ready', message: READY_MESSAGE + qualification };
  } catch {
    return { status: 'invalid-folder', message: 'This folder is not a complete prepared runtime, or files differ from its installation metadata. Check installation.json, Core/Framework hashes, SDK/Core/Framework license notices, runtime companions and required shaders; re-run setup with your accepted official SDK. Existing runtime authorization is unchanged.' };
  }
}

class AssetDirectoryRequests {
  constructor(send, timeoutMs = 5000) { this.send = send; this.timeoutMs = timeoutMs; this.pending = new Map(); }
  request(kind, directory) {
    if (!['model', 'runtime'].includes(kind)) return Promise.resolve(false);
    return new Promise(resolve => {
      const requestId = randomBytes(16).toString('hex');
      const finish = applied => { clearTimeout(timer); this.pending.delete(requestId); resolve(applied); };
      const timer = setTimeout(() => finish(false), this.timeoutMs);
      this.pending.set(requestId, { kind, finish });
      try {
        if (this.send({ type: kind === 'model' ? 'modelDirectory' : 'runtimeDirectory', requestId, path: directory }) === false) finish(false);
      } catch { finish(false); }
    });
  }
  acknowledge(message) {
    if (message?.type !== 'assetDirectoryApplied') return;
    const operation = this.pending.get(message.requestId);
    if (operation && operation.kind === message.kind) operation.finish(message.applied === true);
  }
  cancelAll() { for (const operation of this.pending.values()) operation.finish(false); }
}

module.exports = { inspectRuntimeDirectory, AssetDirectoryRequests };
