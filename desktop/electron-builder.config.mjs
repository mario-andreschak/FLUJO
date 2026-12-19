// How the desktop app is packaged. "npm run prepare:app" must have filled stage/ for the system this runs on.
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./stage/server/node_modules/flujo-ai/package.json', import.meta.url), 'utf8'));

export default {
  appId: 'co.flujo.desktop',
  productName: 'FLUJO Desktop',
  copyright: 'FLUJO',
  extraMetadata: { version },
  directories: { output: 'dist', buildResources: 'icons' },
  files: ['package.json', 'src/**/*', 'icons/**/*'],
  // Node.js and the server's files stay outside the archive: programs and libraries cannot run from inside it. Type
  // descriptions and source maps are for people who write code against a package, and are half of all files.
  extraResources: [
    { from: 'stage/node', to: 'node', filter: ['**/*'] },
    { from: 'stage/server', to: 'server', filter: ['package.json'] },
    { from: 'stage/server/node_modules', to: 'server/node_modules', filter: ['**/*', '!**/*.d.{ts,mts,cts}', '!**/*.map', 'flujo-ai/**/*'] },
  ],
  asar: true,
  npmRebuild: false,
  // Everything the server needs is started with the carried Node.js, so the app's own program can refuse to act as one.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  publish: { provider: 'github', owner: 'mario-andreschak', repo: 'FLUJO' },
  win: { target: 'nsis', icon: 'icons/icon.ico' },
  nsis: {
    artifactName: 'flujo-desktop-setup.${ext}',
    oneClick: true,
    perMachine: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'FLUJO Desktop',
    uninstallDisplayName: 'FLUJO Desktop ${version}',
    deleteAppDataOnUninstall: false,
  },
  mac: {
    target: 'dmg',
    icon: 'icons/icon.png',
    category: 'public.app-category.productivity',
    // Signed by this computer only, not by Apple. docs/start-here/desktop.md says how to open such an app.
    identity: '-',
    hardenedRuntime: false,
    notarize: false,
    // Node.js and the AI programs FLUJO carries keep the signatures their makers gave them.
    signIgnore: ['/Contents/Resources/(node|server)/'],
    extendInfo: {
      NSMicrophoneUsageDescription: 'FLUJO uses the microphone when you talk to your assistant.',
      NSCameraUsageDescription: 'FLUJO uses the camera only when you ask it to.',
    },
  },
  dmg: { artifactName: 'flujo-desktop-mac-${arch}.${ext}', title: 'FLUJO Desktop' },
  linux: {
    target: ['AppImage', 'deb'],
    icon: 'icons/icon.png',
    category: 'Utility',
    synopsis: 'Build and run AI assistants and automations on your own computer',
    maintainer: 'flujo-app <flujo-app@users.noreply.github.com>',
    artifactName: 'flujo-desktop-linux-${arch}.${ext}',
  },
};
