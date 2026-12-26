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

const browser = ((globalThis as { __flujoToolBrowser?: { fetch?: BrowserFetch } }).__flujoToolBrowser ??= {});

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
  tellChangeEverywhere('servers');
}

function run(...step: string[]) {
  const app = shippedMcpAppRoot();
  const script = path.join(app, 'mcp-servers', 'browser', 'scripts', 'install-browser.mjs');
  return runToEnd([process.execPath, script, ...step], { cwd: app, env: { ...programEnvironment(), FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: '0' } });
}

const isLeftOut = ({ FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: skip, FLUJO_BROWSER_EXECUTABLE_PATH: own } = process.env) =>
  Boolean(own?.trim()) || /^(?:1|true|yes|on)$/i.test(skip?.trim() ?? '');

/**
 * Fetches the browser that the browser app drives, when this computer does not have it. It is no part of the installation,
 * so FLUJO opens without waiting for it. An agent that needs it sooner waits for the same download.
 */
export async function fetchToolBrowser(): Promise<void> {
  if (isLeftOut()) return;
  for (let wait = FIRST_WAIT_MS; (await run('--is-there')).code !== 0; wait = Math.min(wait * 2, LONGEST_WAIT_MS)) {
    tell('running');
    const { code, output } = await run();
    if (code === 0) break;
    log.warn('The browser of the browser app could not be fetched yet', output.trim());
    tell(causeIn(output));
    await sleep(wait, undefined, { ref: false });
  }
  tell(undefined);
}
