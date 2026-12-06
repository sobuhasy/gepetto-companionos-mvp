const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { basename, join } = require('node:path');
const { listLocalModels, readLocalAvatarThumbnail } = require('../dist/web/LocalAvatarAssets');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
const byteLimit = 256 * 1024;

async function fixture(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'gepetto-model-catalog-'));
  const root = join(directory, 'models');
  await fs.mkdir(root);
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const model = async (path, name = 'companion.model3.json') => {
    const folder = join(root, path);
    await fs.mkdir(folder, { recursive: true });
    // Catalogue discovery must not parse, decode or load a real rig.
    await fs.writeFile(join(folder, name), 'synthetic catalogue entry; deliberately not JSON');
    return folder;
  };
  return { directory, root, model };
}

test('catalogue preserves labels and encoded local URLs and prefers explicit sibling icons', async t => {
  const { root, model } = await fixture(t);
  const folder = await model('星 companion', 'étoile.model3.json');
  await fs.writeFile(join(folder, 'icon.png'), png);
  await fs.writeFile(join(folder, 'thumbnail.png'), png);
  await fs.writeFile(join(folder, 'texture_00.png'), png);
  const originalOpen = fs.open;
  const opened = [];
  t.mock.method(fs, 'open', async (...args) => {
    opened.push(basename(args[0]));
    return originalOpen(...args);
  });
  const entries = await listLocalModels(root);
  assert.deepEqual(entries, [{
    label: '星 companion / étoile.model3.json',
    modelUrl: '/models/%E6%98%9F%20companion/%C3%A9toile.model3.json',
    thumbnailUrl: '/models/%E6%98%9F%20companion/icon.png?thumbnail=1',
  }]);
  assert.deepEqual(opened, ['icon.png'], 'never opens model JSON, alternate images or texture atlases');
});

test('invalid optional icons fall back to thumbnail.png and unrecognized images stay unused', async t => {
  const { root, model } = await fixture(t);
  const first = await model('First');
  await fs.writeFile(join(first, 'icon.png'), 'not a PNG');
  await fs.writeFile(join(first, 'thumbnail.png'), png);
  const second = await model('Second');
  await fs.writeFile(join(second, 'preview.png'), png);
  await fs.writeFile(join(second, 'texture_00.png'), png);
  const entries = await listLocalModels(root);
  assert.equal(entries.find(entry => entry.modelUrl.includes('/First/')).thumbnailUrl, '/models/First/thumbnail.png?thumbnail=1');
  assert.deepEqual(entries.find(entry => entry.modelUrl.includes('/Second/')), { label: 'Second / companion.model3.json', modelUrl: '/models/Second/companion.model3.json' });
  await assert.rejects(readLocalAvatarThumbnail(root, 'Second/texture_00.png'), /thumbnail path/);
});

test('thumbnail delivery bounds bytes and PNG header dimensions without reading rig data', async t => {
  const { root, model } = await fixture(t);
  const folder = await model('Rig');
  const file = join(folder, 'icon.png');
  await fs.writeFile(file, png);
  const result = await readLocalAvatarThumbnail(root, 'Rig/icon.png');
  assert.deepEqual(result, { data: png, extension: '.png', plainText: false });
  const atLimit = Buffer.alloc(byteLimit);
  png.copy(atLimit);
  await fs.writeFile(file, atLimit);
  assert.equal((await readLocalAvatarThumbnail(root, 'Rig/icon.png')).data.length, byteLimit);
  await fs.appendFile(file, Buffer.from([0]));
  await assert.rejects(readLocalAvatarThumbnail(root, 'Rig/icon.png'), /too large/);
  for (const [offset, value] of [[16, 0], [20, 0], [16, 513], [20, 513], [16, 0xffffffff]]) {
    const invalid = Buffer.from(png);
    invalid.writeUInt32BE(value, offset);
    await fs.writeFile(file, invalid);
    await assert.rejects(readLocalAvatarThumbnail(root, 'Rig/icon.png'), /dimensions/);
  }
  const invalidHeaders = [Buffer.alloc(40), png.subarray(0, 32)];
  for (const offset of [8, 12, 24, 25, 26, 27, 28]) {
    const invalid = Buffer.from(png);
    invalid[offset] = 255;
    invalidHeaders.push(invalid);
  }
  for (const invalid of invalidHeaders) {
    await fs.writeFile(file, invalid);
    await assert.rejects(readLocalAvatarThumbnail(root, 'Rig/icon.png'));
  }
  assert.equal((await listLocalModels(root))[0].thumbnailUrl, undefined, 'invalid optional images do not remove the model');
});

test('thumbnail requests reject traversal, arbitrary filenames, queries and linked directories', async t => {
  const { directory, root, model } = await fixture(t);
  const folder = await model('Rig');
  await fs.writeFile(join(folder, 'icon.png'), png);
  const outside = join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'icon.png'), png);
  await fs.writeFile(join(outside, 'outside.model3.json'), 'synthetic');
  await fs.symlink(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.symlink(folder, join(root, 'internal-link'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const path of ['../outside/icon.png', '%2e%2e/outside/icon.png', 'Rig%5cicon.png', '/Rig/icon.png', 'Rig/icon.png?thumbnail=1', 'Rig/texture.png', 'https://external.invalid/icon.png', 'escape/icon.png', 'internal-link/icon.png']) {
    await assert.rejects(readLocalAvatarThumbnail(root, path), undefined, path);
  }
  assert.deepEqual((await listLocalModels(root)).map(entry => entry.modelUrl), ['/models/Rig/companion.model3.json']);
});

test('thumbnail selection is revalidated at delivery after replacement', async t => {
  const { root, model } = await fixture(t);
  const folder = await model('Rig');
  const file = join(folder, 'icon.png');
  await fs.writeFile(file, png);
  assert.equal((await listLocalModels(root))[0].thumbnailUrl, '/models/Rig/icon.png?thumbnail=1');
  await fs.writeFile(file, Buffer.alloc(byteLimit + 1));
  await assert.rejects(readLocalAvatarThumbnail(root, 'Rig/icon.png'), /too large/);
  await fs.writeFile(file, png);
  assert.deepEqual((await readLocalAvatarThumbnail(root, 'Rig/icon.png')).data, png);
});

test('thumbnail reads remain bounded if an image grows after the initial file stat', async t => {
  const { root, model } = await fixture(t);
  const folder = await model('Rig');
  const file = join(folder, 'icon.png');
  await fs.writeFile(file, png);
  const originalOpen = fs.open;
  let bytesRead = 0;
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await originalOpen(...args);
    let first = true;
    return {
      async stat() {
        const info = await handle.stat();
        if (first) {
          first = false;
          await fs.appendFile(file, Buffer.alloc(byteLimit * 2));
        }
        return info;
      },
      async read(...readArgs) {
        const result = await handle.read(...readArgs);
        bytesRead += result.bytesRead;
        return result;
      },
      close: () => handle.close(),
    };
  });
  await assert.rejects(readLocalAvatarThumbnail(root, 'Rig/icon.png'), /size limit/);
  assert.equal(bytesRead, byteLimit + 1, 'does not read the rest of the growing file');
});

test('catalogue keeps existing result and depth limits', async t => {
  const { root, model } = await fixture(t);
  const folder = await model('Collection', '000.model3.json');
  await Promise.all(Array.from({ length: 205 }, (_, index) => fs.writeFile(join(folder, `${String(index + 1).padStart(3, '0')}.model3.json`), 'synthetic')));
  const originalOpenDirectory = fs.opendir;
  let modelEntriesRead = 0;
  t.mock.method(fs, 'opendir', async (...args) => {
    const directory = await originalOpenDirectory(...args);
    return {
      async *[Symbol.asyncIterator]() {
        for await (const entry of directory) {
          if (entry.isFile() && entry.name.endsWith('.model3.json')) ++modelEntriesRead;
          yield entry;
        }
      },
    };
  });
  assert.equal((await listLocalModels(root)).length, 200);
  assert.equal(modelEntriesRead, 200, 'stops consuming the directory once the model result limit is reached');
  fs.opendir.mock.restore();
  const deepRoot = join(root, 'deep-only');
  await fs.mkdir(deepRoot);
  await fs.mkdir(join(deepRoot, 'a/b/c/d/e/f'), { recursive: true });
  await fs.writeFile(join(deepRoot, 'a/b/c/d/e/f/visible.model3.json'), 'synthetic');
  await fs.mkdir(join(deepRoot, 'a/b/c/d/e/f/g'));
  await fs.writeFile(join(deepRoot, 'a/b/c/d/e/f/g/hidden.model3.json'), 'synthetic');
  assert.deepEqual((await listLocalModels(deepRoot)).map(entry => entry.label), ['a / b / c / d / e / f / visible.model3.json']);
});

test('catalogue streams at most 10000 entries and closes an oversized directory iterator', async t => {
  const { root } = await fixture(t);
  let yielded = 0;
  let closed = false;
  t.mock.method(fs, 'readdir', () => assert.fail('catalogue must not allocate an entire directory listing'));
  t.mock.method(fs, 'opendir', async () => ({
    async *[Symbol.asyncIterator]() {
      try {
        for (let index = 0; index < 10001; index++) {
          ++yielded;
          // Rejected names still consume the global scan budget, without any real asset reads.
          yield { name: `invalid:${index}`, isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true };
        }
      } finally { closed = true; }
    },
  }));
  assert.deepEqual(await listLocalModels(root), []);
  assert.equal(yielded, 10000);
  assert.equal(closed, true, 'early termination releases the directory iterator');
});
