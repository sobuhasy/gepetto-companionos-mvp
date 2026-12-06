'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const stage = path.join(root, '.desktop-stage');

const optionalDesktopModules = {
  'serialport': 'exports.SerialPort = class SerialPort { constructor() { throw new Error("Pico hardware is unavailable in this desktop build. Use the native Live2D companion or a separately configured development build."); } };',
  '@serialport/parser-readline': 'exports.ReadlineParser = class ReadlineParser { constructor() { throw new Error("Optional serial hardware is unavailable in this desktop build."); } };',
  'active-win': 'module.exports = async () => { throw new Error("Active-window monitoring is unavailable in this desktop build."); };',
  'bufferutil': 'throw new Error("Optional native WebSocket acceleration is omitted; the JavaScript implementation is used.");',
  'utf-8-validate': 'throw new Error("Optional native UTF-8 acceleration is omitted; Node validates UTF-8.");',
};

async function stageDesktop() {
  if (path.dirname(stage) !== root || path.basename(stage) !== '.desktop-stage') throw new Error('Unsafe build staging path.');
  await fs.rm(stage, { recursive: true, force: true });
  await fs.mkdir(stage, { recursive: true });
  const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const result = await esbuild.build({
    entryPoints: [path.join(root, 'source', 'web', 'server.ts')], outfile: path.join(stage, 'backend.cjs'),
    bundle: true, platform: 'node', format: 'cjs', target: 'node24', sourcemap: false, minify: false,
    metafile: true, legalComments: 'eof',
    plugins: [{ name: 'optional-desktop-hardware', setup(build) {
      build.onResolve({ filter: /^(serialport|@serialport\/parser-readline|active-win|bufferutil|utf-8-validate)$/ }, args => ({ path: args.path, namespace: 'optional-desktop-hardware' }));
      build.onLoad({ filter: /.*/, namespace: 'optional-desktop-hardware' }, args => ({ contents: optionalDesktopModules[args.path], loader: 'js' }));
    } }],
  });
  const output = Object.values(result.metafile.outputs)[0];
  // The installed app carries no node_modules tree; an unresolved runtime package is a build failure.
  if (output.imports.some(item => item.external && !require('node:module').isBuiltin(item.path))) throw new Error('Desktop backend contains an unpackaged dependency.');
  await fs.mkdir(path.join(stage, 'desktop'), { recursive: true });
  for (const file of ['main.cjs', 'preload.cjs', 'security.cjs', 'migration.cjs', 'appearance-runtime.cjs']) {
    await fs.copyFile(path.join(root, 'desktop', file), path.join(stage, 'desktop', file));
  }
  const publicSource = path.join(root, 'source', 'web', 'public');
  const publicDestination = path.join(stage, 'source', 'web', 'public');
  await fs.mkdir(publicDestination, { recursive: true });
  // Only application source is distributable by default. Runtime, models and audio are deliberately absent.
  for (const file of ['app.js', 'appearance-studio.js', 'character-framing.js', 'avatar-lifecycle.js', 'desktop-setup.js', 'index.html', 'live2d-renderer.js', 'study-session.js', 'styles.css', 'wardrobe.js', 'workspace-navigation.js']) {
    await fs.copyFile(path.join(publicSource, file), path.join(publicDestination, file));
  }
  await fs.mkdir(path.join(stage, 'data', 'prompts'), { recursive: true });
  await fs.copyFile(path.join(root, 'data', 'prompts', 'generated-companion.base.system.txt'), path.join(stage, 'data', 'prompts', 'generated-companion.base.system.txt'));
  await fs.writeFile(path.join(stage, 'package.json'), `${JSON.stringify({
    name: packageJson.name, productName: 'Gepetto CompanionOS Internal Development', version: packageJson.version,
    description: 'Unsigned internal development companion prototype. Commercial licensing review pending.',
    author: packageJson.author, license: packageJson.license, main: 'desktop/main.cjs', type: 'commonjs', dependencies: {},
  }, null, 2)}\n`);
  await fs.writeFile(path.join(stage, 'INTERNAL-DEVELOPMENT.txt'), [
    'Gepetto CompanionOS — INTERNAL DEVELOPMENT BUILD',
    'Unsigned prototype. Not a public release. Commercial licensing review is pending.',
    'No proprietary Cubism SDK runtime or third-party character assets are included.',
    'Users must separately supply an authorized local runtime and model and retain all applicable notices.',
    'The local native companion and browser audio use the same production workspace as the web prototype.',
    '',
  ].join('\n'));
  // Retain notices for packages actually included in the backend bundle.
  const packageRoots = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    const parts = path.resolve(root, input).split(path.sep);
    const index = parts.lastIndexOf('node_modules');
    if (index < 0) continue;
    const end = parts[index + 1]?.startsWith('@') ? index + 3 : index + 2;
    packageRoots.add(parts.slice(0, end).join(path.sep));
  }
  const notices = ['Third-party notices for bundled backend dependencies', ''];
  for (const directory of [...packageRoots].sort()) {
    const info = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
    notices.push(`${info.name}@${info.version} (${info.license || 'See package notices'})`);
    for (const file of await fs.readdir(directory)) {
      if (/^(?:licen[cs]e|copying|notice)(?:\..*)?$/i.test(file) && (await fs.stat(path.join(directory, file))).isFile()) {
        notices.push(await fs.readFile(path.join(directory, file), 'utf8'));
      }
    }
    notices.push('');
  }
  await fs.writeFile(path.join(stage, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n'));
  process.stdout.write(`Staged internal desktop application at ${stage}\n`);
}

if (require.main === module) stageDesktop().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
module.exports = { stageDesktop };
