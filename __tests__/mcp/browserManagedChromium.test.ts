/**
 * A missing managed Chromium is downloaded once and the launch tried again, instead of the browser tool
 * failing until someone runs the installer by hand (#1857).
 */
import {
  installFailure,
  installManagedChromiumOnce,
  isMissingManagedBrowser,
  launchFailureReason,
  launchWithManagedChromium,
} from '../../mcp-servers/browser/src/managedChromium';
import { openSession, shutdownBrowserRuntime } from '../../mcp-servers/browser/src/runtime';

const MISSING = new Error(
  "browserType.launch: Executable doesn't exist at C:\\Users\\me\\AppData\\Local\\ms-playwright\\chromium-1248\\chrome-win64\\chrome.exe\n"
  + '╔══════════════════════════════════╗\n║ Looks like Patchright was just installed or updated. ║',
);

const mockLaunchBrowser = jest.fn();
jest.mock('patchright', () => ({
  chromium: {
    launch: (...args: unknown[]) => mockLaunchBrowser(...args),
    launchPersistentContext: jest.fn(),
  },
}));

const mockInstallChromium = jest.fn();
jest.mock('../../mcp-servers/browser/src/patchrightInstall', () => ({
  installChromium: () => mockInstallChromium(),
}));

function workingBrowser() {
  const page = {
    close: jest.fn(async () => undefined),
    isClosed: jest.fn(() => false),
    mainFrame: jest.fn(() => ({})),
    on: jest.fn(),
    url: jest.fn(() => 'about:blank'),
  };
  const context = {
    close: jest.fn(async () => undefined),
    newPage: jest.fn(async () => page),
    route: jest.fn(async () => undefined),
  };
  return {
    close: jest.fn(async () => undefined),
    isConnected: jest.fn(() => true),
    newContext: jest.fn(async () => context),
    once: jest.fn(),
  };
}

describe('managed Chromium download', () => {
  it('recognises Patchright\'s missing-browser error and keeps only its first line', () => {
    expect(isMissingManagedBrowser(MISSING)).toBe(true);
    expect(isMissingManagedBrowser(new Error('Target page, context or browser has been closed'))).toBe(false);
    expect(launchFailureReason(MISSING)).toMatch(/^browserType\.launch: Executable doesn't exist at .*chrome\.exe$/);
    expect(launchFailureReason(new Error('fetch https://user:secret@proxy.example/x failed'))).not.toContain('secret');
  });

  it('downloads once and launches again when the browser is missing', async () => {
    const install = jest.fn(async () => undefined);
    const launch = jest.fn().mockRejectedValueOnce(MISSING).mockResolvedValueOnce('browser');

    await expect(launchWithManagedChromium(launch, install, async () => false)).resolves.toBe('browser');
    expect(install).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('does not download for other launch failures', async () => {
    const install = jest.fn(async () => undefined);
    const failure = new Error('Missing X server or $DISPLAY');

    await expect(launchWithManagedChromium(jest.fn().mockRejectedValue(failure), install, async () => false)).rejects.toBe(failure);
    expect(install).not.toHaveBeenCalled();
  });

  it('waits for a download that is under way, whatever the half of the browser that is there says', async () => {
    const install = jest.fn(async () => undefined);
    const launch = jest.fn().mockRejectedValueOnce(new Error('browserType.launch: spawn UNKNOWN')).mockResolvedValueOnce('browser');

    await expect(launchWithManagedChromium(launch, install, async () => true)).resolves.toBe('browser');
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('goes on waiting when Patchright gives up waiting for a download that still runs', async () => {
    const gaveUp = installFailure('exit 1', 'Failed to install browsers\nError: \n╔════╗\n║ An active lockfile is found at: ║\n╚════╝\n');
    const install = jest.fn().mockRejectedValueOnce(gaveUp).mockRejectedValueOnce(gaveUp).mockResolvedValueOnce(undefined);
    const launch = jest.fn().mockRejectedValueOnce(MISSING).mockResolvedValueOnce('browser');

    await expect(launchWithManagedChromium(launch, install, async () => true)).resolves.toBe('browser');
    expect(install).toHaveBeenCalledTimes(3);
  });

  it('names what stopped the download, not the last line of the installer', () => {
    const output = 'Downloading Chrome\nError: connect ECONNREFUSED 10.0.0.1:443\n    at TCPConnectWrap.afterConnect (node:net:1638:16)\n'
      + 'Failed to install browsers\nError: Failed to download Chrome, caused by\nError: Download failure, code=1\n    at ChildProcess._handle.onexit (node:internal/child_process:293:12)\n';
    expect(launchFailureReason(installFailure('exit 1', output))).toBe('Downloading Chromium failed: exit 1: Error: connect ECONNREFUSED 10.0.0.1:443');
    expect(launchFailureReason(installFailure('SIGKILL', 'Downloading Chrome\n'))).toBe('Downloading Chromium failed: SIGKILL: Downloading Chrome');
  });

  it('shares one download between callers and tries again after a failed one', async () => {
    let finish: () => void = () => undefined;
    const install = jest.fn<Promise<void>, []>()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockResolvedValue(undefined);

    const first = installManagedChromiumOnce(install);
    const second = installManagedChromiumOnce(install);
    finish();
    await Promise.all([first, second]);
    expect(install).toHaveBeenCalledTimes(1);

    const failing = jest.fn(async () => { throw new Error('offline'); });
    await expect(installManagedChromiumOnce(failing)).rejects.toThrow('offline');
    await expect(installManagedChromiumOnce(install)).resolves.toBeUndefined();
    expect(install).toHaveBeenCalledTimes(2);
  });
});

describe('browser sessions without a downloaded Chromium', () => {
  const savedEnv = { ...process.env };

  afterEach(async () => {
    await shutdownBrowserRuntime();
    mockLaunchBrowser.mockReset();
    mockInstallChromium.mockReset();
    process.env = { ...savedEnv };
  });

  it('opens a session after downloading the missing browser', async () => {
    let installed = false;
    mockInstallChromium.mockImplementation(async () => { installed = true; });
    mockLaunchBrowser.mockImplementation(async () => {
      if (!installed) throw MISSING;
      return workingBrowser();
    });

    await expect(openSession('fresh-desktop', new AbortController().signal, 'run:owner'))
      .resolves.toMatchObject({ id: 'fresh-desktop' });
    expect(mockInstallChromium).toHaveBeenCalledTimes(1);
  });

  it('names the cause when the download fails as well', async () => {
    mockInstallChromium.mockRejectedValue(new Error('Downloading Chromium failed: exit 1: getaddrinfo ENOTFOUND cdn.playwright.dev'));
    mockLaunchBrowser.mockRejectedValue(MISSING);

    await expect(openSession('offline-desktop', new AbortController().signal, 'run:owner')).rejects.toMatchObject({
      code: 'BROWSER_UNAVAILABLE',
      message: expect.stringContaining('ENOTFOUND cdn.playwright.dev'),
    });
  });

  it('leaves a configured browser executable alone', async () => {
    process.env.FLUJO_BROWSER_EXECUTABLE_PATH = 'C:\\missing\\chrome.exe';
    mockLaunchBrowser.mockRejectedValue(MISSING);

    await expect(openSession('own-browser', new AbortController().signal, 'run:owner')).rejects.toMatchObject({
      code: 'BROWSER_UNAVAILABLE',
      message: expect.stringContaining("Executable doesn't exist"),
    });
    expect(mockInstallChromium).not.toHaveBeenCalled();
  });
});
