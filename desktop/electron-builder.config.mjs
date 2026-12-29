// How the desktop app is packaged. "npm run prepare:app" must have filled stage/ for the system this runs on.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./stage/server/node_modules/flujo-ai/package.json', import.meta.url), 'utf8'));

const config = {
  appId: 'co.flujo.desktop',
  productName: 'FLUJO Desktop',
  copyright: 'FLUJO',
  extraMetadata: { version },
  directories: { output: 'dist', buildResources: 'icons' },
  files: ['package.json', 'src/**/*', 'icons/**/*'],
  // Node.js and the server's files stay outside the archive: programs and libraries cannot run from inside it. The
  // packager leaves out a folder named node_modules unless it is named itself.
  extraResources: [
    { from: 'stage/node', to: 'node', filter: ['**/*'] },
    { from: 'stage/server', to: 'server', filter: ['package.json'] },
    { from: 'stage/server/node_modules', to: 'server/node_modules', filter: ['**/*'] },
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
    include: 'installer.nsh',
  },
  mac: {
    target: 'dmg',
    icon: 'icons/icon.png',
    category: 'public.app-category.productivity',
    // Signed by this computer only, not by Apple. docs/start-here/desktop.md says how to open such an app. Node.js and
    // the AI programs inside Resources keep the signatures their makers gave them; the packager's own signing would
    // replace those, and opens every file at once to look for them.
    identity: '-',
    hardenedRuntime: false,
    notarize: false,
    sign: ({ app }) => { execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' }); },
    extendInfo: {
      NSMicrophoneUsageDescription: 'FLUJO uses the microphone when you talk to your assistant.',
      NSCameraUsageDescription: 'FLUJO uses the camera only when you ask it to.',
    },
  },
  dmg: { artifactName: 'flujo-desktop-mac-${arch}.${ext}', title: 'FLUJO Desktop' },
  // This version of the AppImage start code runs without libfuse2, which new Linux systems no longer have.
  toolsets: { appimage: '1.0.3' },
  linux: {
    target: ['AppImage', 'deb'],
    icon: 'icons/icon.png',
    category: 'Utility',
    syncDesktopName: true,
    synopsis: 'Build and run AI assistants and automations on your own computer',
    maintainer: 'flujo-app <flujo-app@users.noreply.github.com>',
    artifactName: 'flujo-desktop-linux-${arch}.${ext}',
  },
};

export default config;
