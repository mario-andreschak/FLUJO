// The FLUJO desktop app: a window, a taskbar and tray symbol around the same FLUJO server every other install runs.
// The pages come from that server on this computer and get no access to Electron or Node.js.
import { BrowserWindow, Menu, Notification, Tray, app, dialog, nativeImage, powerMonitor, screen, session, shell, systemPreferences } from 'electron';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHOICES, mayClose, tellWhoAsked, waitUntilGone } from './closing.mjs';
import { UnreadableNoteError, installedFlujo, isNewer, loginShellPath, serverEnvironment } from './environment.mjs';
import { isFleetView, isFlujo, mayUse, navigationFor, windowFor } from './links.mjs';
import { loadingPage } from './loading-page.mjs';
import { applicationMenu, contextMenu, trayMenu } from './menus.mjs';
import { Preferences, visibleBounds } from './preferences.mjs';
import { FlujoServer } from './server.mjs';
import { textFor, texts } from './text.mjs';
import { RELEASES_URL, Updates } from './updates.mjs';

const APP_ID = 'co.flujo.desktop';
const SLOW_START_MS = 20_000;
const UPDATE_HINT_EVERY_MS = 7 * 24 * 60 * 60_000;
const SAFE_PAGE = Object.freeze({ contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: true });

const here = path.dirname(fileURLToPath(import.meta.url));
const icons = path.join(here, '..', 'icons');
// Unpacked next to the app by electron-builder; desktop/stage holds the same two folders while developing.
const resources = app.isPackaged ? process.resourcesPath : path.join(here, '..', 'stage');
const flujoPackage = path.join(resources, 'server', 'node_modules', 'flujo-ai');
const nodeHome = path.join(resources, 'node');
const nodeDirectory = process.platform === 'win32' ? nodeHome : path.join(nodeHome, 'bin');
const node = path.join(nodeDirectory, process.platform === 'win32' ? 'node.exe' : 'node');

const userData = app.getPath('userData');
const logs = path.join(userData, 'logs');
const serverLog = path.join(logs, 'server.log');
const note = (line) => {
  try {
    mkdirSync(logs, { recursive: true });
    appendFileSync(path.join(logs, 'app.log'), `${new Date().toISOString()} ${line}\n`);
  } catch { /* A full disk must not stop the app. */ }
};

const preferences = new Preferences(path.join(userData, 'app.json'));
let t = texts('en');
let server = null;
let window = null;
let tray = null;
let updates = null;
/** @type {'running' | 'stopping' | 'stopped'} */
let life = 'running';

const appUrl = () => (server?.state.name === 'ready' ? server.state.url : null);
const openInBrowser = (url) => { if (navigationFor(url, null) === 'browser') void shell.openExternal(url); };

function show() {
  if (!window) createWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

let stopping = null;
async function stopEverything() {
  life = 'stopping';
  for (const open of BrowserWindow.getAllWindows()) open.hide();
  tray?.destroy();
  tray = null;
  await server?.stop();
  life = 'stopped';
}
/** For the end of the session: whatever is not saved then, the computer never waits for an answer. */
const quitNow = () => (stopping ??= stopEverything());

async function askAboutNotSaved(notSaved, allSaved) {
  const parent = window?.isVisible() ? [window] : [];
  const { response } = await dialog.showMessageBox(...parent, {
    type: 'warning', title: 'FLUJO', message: t('notSavedTitle'), detail: `${textFor(notSaved, app.getLocale())}\n\n${t('notSavedDetail')}`,
    buttons: CHOICES.map((choice) => t(choice)), defaultId: 0, cancelId: 0, noLink: true, signal: allSaved,
  });
  return CHOICES[response];
}

let asking = null;
let ending = null;
let lastWish = null;
/** Ends FLUJO and then does what the person asked for last, once nothing would be lost or the person says so. */
function quitThen(finish) {
  lastWish = finish;
  const go = () => { ending ??= quitNow().then(() => lastWish()); };
  if (stopping || !server) { go(); return; }
  asking ??= mayClose(server, { ask: askAboutNotSaved, later: go })
    .then((may) => { if (may) go(); })
    .finally(() => { asking = null; });
}

/** @param {boolean} [wanted] @returns {boolean | null} `null` where the system leaves that to the person */
function startAtSignIn(wanted) {
  if (process.platform === 'linux') return null;
  if (wanted !== undefined) app.setLoginItemSettings({ openAtLogin: wanted, args: ['--hidden'] });
  return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
}

const actions = {
  show,
  quit: () => app.quit(),
  openInBrowser: () => { if (appUrl()) void shell.openExternal(appUrl()); },
  showLog: () => { shell.showItemInFolder(serverLog); },
  setKeepRunning: (value) => { void preferences.set('keepRunning', value); refreshTray(); },
  setStartAtSignIn: (value) => { startAtSignIn(value); refreshTray(); },
  checkForUpdates: async () => {
    const outcome = await updates.check();
    const { found } = updates;
    if (outcome === 'found' && found && !updates.replacesItself) { void actions.update(); return; }
    const message = outcome === 'failed' ? t('updateCheckFailed')
      : outcome === 'current' ? t('upToDate', { version: app.getVersion() })
        : t(found?.ready ? 'updateReady' : 'updateDownloading', { version: found?.version });
    await dialog.showMessageBox({ type: outcome === 'failed' ? 'warning' : 'info', title: 'FLUJO', message });
  },
  update: async () => {
    if (!updates.found?.ready) { void shell.openExternal(RELEASES_URL); return; }
    quitThen(() => updates.install());
  },
};

function tell(title, body, clicked) {
  if (!Notification.isSupported()) return false;
  const hint = new Notification({ title, body });
  hint.on('click', clicked);
  hint.show();
  return true;
}

function updateFound({ version, ready }) {
  refreshTray();
  if (updates.replacesItself && !ready) return;
  if (Date.now() - preferences.get('toldAboutUpdateAt') < UPDATE_HINT_EVERY_MS) return;
  if (tell('FLUJO', t(ready ? 'updateReady' : 'updateAvailable', { version }), () => void actions.update())) void preferences.set('toldAboutUpdateAt', Date.now());
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(trayMenu({
    t, actions, update: updates?.found ?? null, keepsRunning: preferences.get('keepRunning'),
    startsAtSignIn: startAtSignIn(),
  }));
}

function createTray() {
  const file = { win32: 'icon.ico', darwin: 'trayTemplate.png' }[process.platform] ?? 'tray.png';
  try { tray = new Tray(nativeImage.createFromPath(path.join(icons, file))); }
  catch (error) { note(`No tray: ${error.message}`); return; }
  tray.setToolTip('FLUJO');
  if (process.platform !== 'darwin') tray.on('click', show);
  refreshTray();
}

const iconData = () => `data:image/png;base64,${nativeImage.createFromPath(path.join(icons, 'icon.png')).resize({ width: 224 }).toPNG().toString('base64')}`;

let shownState = null;
function showState(state) {
  if (!window || life !== 'running') return;
  if (state.name === 'ready') {
    shownState = state.name;
    void window.loadURL(state.url);
    return;
  }
  const title = t(state.name === 'restarting' ? 'restarting' : 'starting');
  if (shownState === title) return;
  shownState = title;
  const load = (detail) => void window.loadURL(loadingPage({ title, detail, icon: iconData(), language: app.getLocale() }));
  load('');
  setTimeout(() => { if (window && shownState === title) load(t('startingSlow')); }, SLOW_START_MS);
}

let asksAboutLate = false;
/** It goes on starting behind the question, which closes by itself once FLUJO answers or ends. */
async function askAboutLate() {
  if (asksAboutLate || life !== 'running') return;
  asksAboutLate = true;
  show();
  const over = new AbortController();
  const look = ({ name }) => { if (name !== 'late') over.abort(); };
  server.on('state', look);
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning', title: 'FLUJO', message: t('lateTitle'), detail: t('lateDetail'),
    buttons: [t('wait'), t('tryAgain'), t('showLog'), t('quit')], defaultId: 0, cancelId: 0, noLink: true, signal: over.signal,
  });
  server.off('state', look);
  asksAboutLate = false;
  if (over.signal.aborted) return;
  if (response === 1) { await server.stop(); if (life === 'running') server.start(); }
  if (response === 2) actions.showLog();
  if (response === 3) app.quit();
}

async function explainFailure({ broken }) {
  show();
  const { response } = await dialog.showMessageBox(window, {
    type: 'error', title: 'FLUJO', message: t('failedTitle'), detail: broken ? t('linkToNowhere', broken) : t('failedDetail'), buttons: [t('tryAgain'), t('showLog'), t('quit')], defaultId: 0, cancelId: 0, noLink: true,
  });
  if (response === 2) { app.quit(); return; }
  if (response === 1) actions.showLog();
  server.start();
}

function createWindow() {
  const saved = preferences.get('window');
  const bounds = visibleBounds(saved, screen.getAllDisplays().map(({ workArea }) => workArea));
  window = new BrowserWindow({
    width: 1400, height: 900, ...bounds, minWidth: 400, minHeight: 500, show: false, title: 'FLUJO', autoHideMenuBar: true,
    icon: path.join(icons, process.platform === 'win32' ? 'icon.ico' : 'icon.png'), webPreferences: SAFE_PAGE,
  });
  if (saved?.maximized) window.maximize();
  shownState = null;
  const remember = () => { if (window) void preferences.set('window', { ...window.getNormalBounds(), maximized: window.isMaximized() }); };
  window.on('close', (event) => {
    remember();
    if (life !== 'running') return;
    event.preventDefault();
    if (!preferences.get('keepRunning')) { app.quit(); return; }
    window.hide();
    if (!preferences.get('toldAboutTray') && tell(t('stillRunning'), t('stillRunningDetail'), show)) void preferences.set('toldAboutTray', true);
  });
  window.on('session-end', () => void quitNow());
  window.on('closed', () => { window = null; });
  window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) note(`Page ${url} did not load: ${description} (${code})`);
  });
  window.webContents.on('render-process-gone', (_event, { reason }) => {
    note(`The page ended: ${reason}`);
    if (reason !== 'clean-exit' && life === 'running') { shownState = null; showState(server.state); }
  });
  showState(server.state);
}

/** Every page, sign-in windows included, follows the same rules about where it may go. */
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler((details) => {
    const place = windowFor(details, appUrl(), contents.getURL());
    if (place === 'browser') openInBrowser(details.url);
    if (place === 'browser' || place === 'deny') return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: path.join(icons, 'icon.png'), webPreferences: SAFE_PAGE } };
  });
  const guard = (event) => {
    const from = contents.getURL();
    const place = navigationFor(event.url, appUrl(), { popup: !isFlujo(from, appUrl()) && !isFleetView(from), from });
    if (place === 'stay') return;
    event.preventDefault();
    if (place === 'browser') openInBrowser(event.url);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', (event) => { if (event.isMainFrame) guard(event); });
  // A sign-in window has no address bar, so its title says which site is asking.
  contents.on('page-title-updated', (event, title) => {
    const owner = BrowserWindow.fromWebContents(contents);
    if (!owner || owner === window || isFlujo(contents.getURL(), appUrl())) return;
    event.preventDefault();
    try { owner.setTitle(`${new URL(contents.getURL()).host} – ${title}`); } catch { owner.setTitle(title); }
  });
  contents.on('context-menu', (_menuEvent, params) => contextMenu({ t, contents, params, openInBrowser }).popup());
});

function protectSession() {
  const pages = session.defaultSession;
  // Some sign-in pages turn away anything that calls itself Electron.
  pages.setUserAgent(pages.getUserAgent().replace(/\s(?:Electron|FLUJO\S*|flujo-desktop)\/\S+/g, ''));
  pages.setPermissionRequestHandler(async (_contents, permission, decide, details) => {
    const allowed = mayUse(permission, details.requestingUrl, appUrl());
    if (allowed && permission === 'media' && process.platform === 'darwin') {
      const kinds = (details.mediaTypes ?? []).map((kind) => (kind === 'video' ? 'camera' : 'microphone'));
      const granted = await Promise.all(kinds.map((kind) => systemPreferences.askForMediaAccess(kind)));
      decide(granted.every(Boolean));
      return;
    }
    decide(allowed);
  });
  pages.setPermissionCheckHandler((_contents, permission, origin) => mayUse(permission, origin, appUrl()));
}

/** Never opens an empty FLUJO in silence while the person's own is on this computer. `undefined` when the person quits. */
async function findInstalled() {
  let chosen;
  for (;;) {
    try { return await installedFlujo({ known: preferences.get('installedIn') }); } catch (error) {
      if (!(error instanceof UnreadableNoteError)) throw error;
      note(error.message);
      const { response } = await dialog.showMessageBox({
        type: 'warning', title: 'FLUJO', message: t('unreadableNote'), detail: `${chosen ? `${t('noFlujoIn', { folder: chosen })}\n\n` : ''}${t('unreadableNoteDetail', { file: error.file })}`,
        buttons: [t('chooseFolder'), t('tryAgain'), t('openWithout'), t('quit')], defaultId: 0, cancelId: 3, noLink: true,
      });
      if (response === 3) return undefined;
      if (response === 2) return null;
      if (response === 0) {
        ({ filePaths: [chosen] } = await dialog.showOpenDialog({ title: t('chooseFolder'), properties: ['openDirectory', 'showHiddenFiles'] }));
        if (chosen) await preferences.set('installedIn', chosen);
      }
    }
  }
}

async function startServer() {
  const { version } = JSON.parse(readFileSync(path.join(flujoPackage, 'package.json'), 'utf8'));
  const [installed, shellPath] = await Promise.all([findInstalled(), loginShellPath()]);
  if (installed === undefined) { app.quit(); return false; }
  const environment = serverEnvironment({ nodeDirectory, shellPath, data: installed?.data });
  server = new FlujoServer({
    node, launcher: path.join(flujoPackage, 'bin', 'flujo.mjs'), logFile: serverLog, environment,
    startWithComputer: (wanted) => {
      const starts = startAtSignIn(wanted);
      if (wanted !== undefined) refreshTray();
      return starts;
    },
  });
  if (installed && isNewer(installed.version, version)) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', title: 'FLUJO', message: t('olderThanInstalled', { own: version, installed: installed.version }),
      detail: t('olderThanInstalledDetail'), buttons: [t('downloadLatest'), t('quit')], defaultId: 0, cancelId: 1, noLink: true,
    });
    if (response === 0) await shell.openExternal(RELEASES_URL);
    app.quit();
    return false;
  }
  server.on('state', (state) => {
    note(`FLUJO: ${JSON.stringify(state)}`);
    showState(state);
    if (state.name === 'failed') void explainFailure(state);
    if (state.name === 'late') void askAboutLate();
  });
  server.start();
  return true;
}

if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
const wantsToQuit = (argv) => argv.includes('--quit');

if (wantsToQuit(process.argv)) void quitOtherApp();
else if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  let askedToQuitBy;
  app.on('second-instance', (_event, argv, _directory, asker) => {
    if (!wantsToQuit(argv)) {
      if (life === 'running' && server) show();
      return;
    }
    // The setup asks again and again until this app is gone.
    if (asker.address === askedToQuitBy) return;
    askedToQuitBy = asker.address;
    if (server) tellWhoAsked(server, asker.address);
    // The setup lies above everything else.
    if (server?.notSaved) show();
    app.quit();
  });
  app.on('activate', () => { if (life === 'running' && server) show(); });
  app.on('window-all-closed', () => { /* FLUJO goes on in the tray; only Quit ends it. */ });
  app.on('before-quit', (event) => {
    if (life === 'stopped') return;
    event.preventDefault();
    quitThen(() => app.quit());
  });
  process.on('uncaughtException', (error) => note(`Error: ${error?.stack ?? error}`));
  process.on('unhandledRejection', (error) => note(`Error: ${error?.stack ?? error}`));

  // Electron becomes ready only after this module has finished loading, so nothing here may wait for it.
  void app.whenReady().then(begin).catch((error) => {
    note(`Could not begin: ${error?.stack ?? error}`);
    dialog.showErrorBox(t('failedTitle'), String(error?.message ?? error));
    app.exit(1);
  });
}

/** "--quit" ends the running app and returns once it is gone; the Windows setup waits for that. */
async function quitOtherApp() {
  // Asking for the lock hands the running app this start's "--quit". The lock is free once that app has ended.
  const isGone = await waitUntilGone((address) => app.requestSingleInstanceLock({ address }));
  app.exit(isGone ? 0 : 1);
}

async function begin() {
  t = texts(app.getLocale());
  note(`FLUJO Desktop ${app.getVersion()} on ${process.platform} ${process.arch}`);
  protectSession();
  powerMonitor.on('shutdown', () => void quitNow());
  updates = new Updates({ log: note, changed: updateFound });
  Menu.setApplicationMenu(applicationMenu({ t, actions }));
  if (await startServer()) {
    createTray();
    if (!process.argv.includes('--hidden')) show();
    updates.watch();
  }
}
