// Finds newer releases of the app. Windows and the Linux AppImage replace themselves; everywhere else the person is
// pointed to the download, because macOS refuses to replace an app without an Apple signature.
import { app } from 'electron';
import updater from 'electron-updater';

const FIRST_CHECK_MS = 30_000;
const EVERY_MS = 6 * 60 * 60_000;
export const RELEASES_URL = 'https://github.com/mario-andreschak/FLUJO/releases/latest';

const replacesItself = () => process.platform === 'win32' || (process.platform === 'linux' && Boolean(process.env.APPIMAGE));

export class Updates {
  #changed;
  #log;
  #checking = null;
  /** null, or { version, ready }: ready means downloaded and waiting for a restart. */
  found = null;

  constructor({ changed, log }) {
    this.#changed = changed;
    this.#log = log;
    const { autoUpdater } = updater;
    autoUpdater.logger = null;
    autoUpdater.autoDownload = replacesItself();
    // Replacing the app takes a minute or two. Someone who quits and opens it again must not wait for that unasked.
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('error', (error) => this.#log(`Update: ${String(error?.message ?? error).split('\n')[0]}`));
    autoUpdater.on('update-available', ({ version }) => this.#found(version, false));
    autoUpdater.on('update-downloaded', ({ version }) => this.#found(version, true));
  }

  #found(version, ready) {
    this.found = { version, ready };
    this.#changed(this.found);
  }

  watch() {
    if (!app.isPackaged) return;
    setTimeout(() => void this.check(), FIRST_CHECK_MS);
    setInterval(() => void this.check(), EVERY_MS);
  }

  /** 'found', 'current' or 'failed'. A release whose app files are still being built counts as failed, and is found later. */
  check() {
    this.#checking ??= updater.autoUpdater.checkForUpdates()
      .then((result) => (result?.isUpdateAvailable ? 'found' : 'current'), () => 'failed')
      .finally(() => { this.#checking = null; });
    return this.#checking;
  }

  get replacesItself() { return replacesItself(); }

  install() { updater.autoUpdater.quitAndInstall(false, true); }
}
