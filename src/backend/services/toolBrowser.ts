import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { BrowserFetch } from '@/shared/types/mcp/appStatus';
import { createLogger } from '@/utils/logger';
import { runToEnd } from '@/utils/process/runToEnd';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { shippedMcpAppRoot } from './mcp/shippedServers';
import { programEnvironment } from './newVersions/programs';

const log = createLogger('backend/services/toolBrowser');

const FIRST_WAIT_MS = 60_000;
const LONGEST_WAIT_MS = 10 * 60_000;

interface ToolBrowser {
  fetch?: BrowserFetch;
  stop: AbortController;
  work?: Promise<void>;
}
const browser = ((globalThis as { __flujoToolBrowser?: ToolBrowser }).__flujoToolBrowser ??= { stop: new AbortController() });

/** What the installer calls the causes a person can do something about (classifyBrowserInstallFailure). */
const CAUSES: Record<string, BrowserFetch | undefined> = {
  DNS: 'offline', TIMEOUT: 'offline', PROXY_AUTH: 'proxy', TLS_TRUST: 'certificate', FILESYSTEM: 'disk',
};
const causeIn = (output: string) => CAUSES[/ failed \((\w+), exit/.exec(output)?.[1] ?? ''] ?? 'failed';

/** Whether the browser of the browser app is fetched right now, or could not be fetched yet. */
export const toolBrowserFetch = () => browser.fetch;

function tell(fetch?: BrowserFetch): void {
  if (browser.fetch === fetch) return;
  browser.fetch = fetch;
  tellChangeEverywhere('connections');
}

function run(...step: string[]) {
  const app = shippedMcpAppRoot();
  const script = path.join(app, 'mcp-servers', 'browser', 'scripts', 'install-browser.mjs');
  return runToEnd([process.execPath, script, ...step], { cwd: app, env: { ...programEnvironment(), FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: '0' }, signal: browser.stop.signal });
}

const isLeftOut = ({ FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: skip, FLUJO_BROWSER_EXECUTABLE_PATH: own } = process.env) =>
  Boolean(own?.trim()) || /^(?:1|true|yes|on)$/i.test(skip?.trim() ?? '');

/**
 * Fetches the browser that the browser app drives, when this computer does not have it. It is no part of the installation,
 * so FLUJO opens without waiting for it. An agent that needs it sooner waits for the same download.
 */
export function fetchToolBrowser(): Promise<void> {
  return browser.work = isLeftOut() ? Promise.resolve() : fetchUntilThere(browser.stop.signal);
}

/** FLUJO ends, and with it the download. The next start fetches the browser. */
export async function endToolBrowserFetch(): Promise<void> {
  browser.stop.abort();
  await browser.work;
}

async function fetchUntilThere(ends: AbortSignal): Promise<void> {
  for (let wait = FIRST_WAIT_MS; (await run('--is-there')).code !== 0; wait = Math.min(wait * 2, LONGEST_WAIT_MS)) {
    tell('running');
    const { code, output } = await run();
    if (code === 0 || ends.aborted) break;
    log.warn('The browser of the browser app could not be fetched yet', output.trim());
    tell(causeIn(output));
    await sleep(wait, undefined, { ref: false, signal: ends }).catch(() => undefined);
    if (ends.aborted) break;
  }
  tell(undefined);
}
