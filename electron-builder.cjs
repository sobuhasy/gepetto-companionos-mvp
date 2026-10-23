'use strict';

module.exports = {
  appId: 'dev.gepetto.companionos.internal',
  productName: 'Gepetto CompanionOS Internal Development',
  directories: { app: '.desktop-stage', output: 'desktop-artifacts' },
  // A fully whitelisted stage makes all executable entry points explicit and works with utilityProcess.
  asar: false,
  files: ['**/*', '!**/*.map', '!node_modules/**'],
  npmRebuild: false,
  nodeGypRebuild: false,
  publish: null,
  electronVersion: require('./package.json').devDependencies.electron,
  artifactName: 'Gepetto-Internal-Development-${version}-${arch}-Setup.${ext}',
  win: { target: [{ target: 'nsis', arch: ['x64'] }], requestedExecutionLevel: 'asInvoker', signExecutable: false },
  nsis: {
    oneClick: true, perMachine: false, allowElevation: false, createDesktopShortcut: true, createStartMenuShortcut: true,
    shortcutName: 'Gepetto CompanionOS Internal Development', deleteAppDataOnUninstall: false, runAfterFinish: false,
  },
};
