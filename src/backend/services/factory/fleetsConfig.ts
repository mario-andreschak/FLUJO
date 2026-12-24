import { StorageKey } from '@/shared/types/storage';
import type { FactoryFleetLinks, FactoryFleetSettingsInput, FactoryFleetSettingsView } from '@/shared/types/factoryFleets';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { decryptApiKey, encryptApiKey } from '@/utils/encryption';

/**
 * Where the Waves FACTORY view finds the swarm fleets (#1817): FACTORY's fleet view server (`factory operator present`)
 * and its two tokens. A FLUJO setting (Automations → Teams at work → the fleets' connection), tokens encrypted like model keys;
 * without one, the environment as before:
 *
 *   FACTORY_FLEETS_URL=http://127.0.0.1:4344/v1/fleets
 *   FACTORY_FLEETS_TOKEN=<the viewer token>
 *   FACTORY_FLEETS_CONTROL_TOKEN=<the control token>   (optional: without it the view is read only)
 *
 * The tokens only ever leave this server towards that address.
 */

type Env = Readonly<Record<string, string | undefined>>;

export interface FactoryFleetsConfig {
  source: 'setting' | 'environment';
  url: URL;
  viewerToken: string;
  controlToken: string | null;
  by: string;
  fleets: Record<string, FactoryFleetLinks>;
}

interface StoredFleetSettings {
  version: 1;
  url: string;
  viewerToken: string;
  controlToken: string | null;
  by: string;
  fleets: Record<string, FactoryFleetLinks>;
}

const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;
const FLEET_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const POLICY_NAME = /^policy\/[a-z0-9][a-z0-9_-]{0,63}$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
export const DEFAULT_FLEET_REQUESTER = 'FLUJO owner';

export class FleetSettingsError extends Error {
  constructor(readonly field: string, message: string) { super(message); }
}

/**
 * The fleet view server's address: `http://127.0.0.1:<port>/v1/fleets` (the server on this machine, as FACTORY serves
 * it) or an `https://` address ending in `/v1/fleets` (one behind a TLS proxy). No user, password, query or fragment.
 */
export function checkFleetsUrl(raw: string): URL | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/v1/fleets') return null;
  if (url.protocol === 'http:') return url.hostname === '127.0.0.1' && url.port ? url : null;
  return url.protocol === 'https:' ? url : null;
}

const cleanBy = (value: unknown): string => typeof value === 'string' && value.trim()
  ? value.trim().replace(/[\r\n\t]+/g, ' ').slice(0, 80) : DEFAULT_FLEET_REQUESTER;

/** Per fleet: `policy` (policy/<name>) and `repo` (owner/name); anything else is dropped. */
export function cleanFleetLinks(value: unknown): Record<string, FactoryFleetLinks> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const links: Record<string, FactoryFleetLinks> = {};
  for (const [fleet, raw] of Object.entries(value as Record<string, unknown>).slice(0, 64)) {
    if (!FLEET_NAME.test(fleet) || !raw || typeof raw !== 'object') continue;
    const { policy, repo } = raw as Record<string, unknown>;
    const entry: FactoryFleetLinks = {
      ...(typeof policy === 'string' && POLICY_NAME.test(policy.trim()) ? { policy: policy.trim() } : {}),
      ...(typeof repo === 'string' && REPO.test(repo.trim()) ? { repo: repo.trim() } : {}),
    };
    if (entry.policy || entry.repo) links[fleet] = entry;
  }
  return links;
}

async function readStored(): Promise<StoredFleetSettings | null> {
  const stored = await loadItem<StoredFleetSettings | null>(StorageKey.FACTORY_FLEETS, null);
  return stored && typeof stored === 'object' && typeof stored.url === 'string' && stored.url ? stored : null;
}

/** A stored token, decrypted; null when absent or unreadable (decryptApiKey answers a mask then). */
async function reveal(encrypted: string | null | undefined): Promise<string | null> {
  if (!encrypted) return null;
  const plain = await decryptApiKey(encrypted);
  return TOKEN.test(plain) ? plain : null;
}

/** The connection to use, or null when none is set up. Throws FACTORY_CONFIG_INVALID for a broken one. */
export async function resolveFleetsConfig(env: Env = process.env): Promise<FactoryFleetsConfig | null> {
  const stored = await readStored();
  if (stored) {
    const url = checkFleetsUrl(stored.url);
    const viewerToken = await reveal(stored.viewerToken);
    if (!url || !viewerToken) throw new Error('FACTORY_CONFIG_INVALID');
    return { source: 'setting', url, viewerToken, controlToken: await reveal(stored.controlToken), by: cleanBy(stored.by), fleets: cleanFleetLinks(stored.fleets) };
  }
  const { FACTORY_FLEETS_URL: rawUrl, FACTORY_FLEETS_TOKEN: viewerToken, FACTORY_FLEETS_CONTROL_TOKEN: controlToken } = env;
  if (!rawUrl || !viewerToken) return null;
  const url = checkFleetsUrl(rawUrl);
  if (!url || !TOKEN.test(viewerToken) || (controlToken && !TOKEN.test(controlToken))) throw new Error('FACTORY_CONFIG_INVALID');
  return { source: 'environment', url, viewerToken, controlToken: controlToken || null, by: cleanBy(env.FACTORY_FLEETS_BY), fleets: {} };
}

/** Whether there is anything to show (a quick check for the view's status). */
export async function fleetsConfigured(env: Env = process.env): Promise<boolean> {
  if (await readStored().catch(() => null)) return true;
  return Boolean(env.FACTORY_FLEETS_URL && env.FACTORY_FLEETS_TOKEN);
}

/** The settings form's view: never the tokens. */
export async function readFleetSettings(env: Env = process.env): Promise<FactoryFleetSettingsView> {
  const stored = await readStored();
  if (stored) {
    return { source: 'setting', url: stored.url, hasViewerToken: Boolean(await reveal(stored.viewerToken)),
      hasControlToken: Boolean(await reveal(stored.controlToken)), by: cleanBy(stored.by), fleets: cleanFleetLinks(stored.fleets) };
  }
  if (env.FACTORY_FLEETS_URL) {
    return { source: 'environment', url: env.FACTORY_FLEETS_URL, hasViewerToken: Boolean(env.FACTORY_FLEETS_TOKEN),
      hasControlToken: Boolean(env.FACTORY_FLEETS_CONTROL_TOKEN), by: cleanBy(env.FACTORY_FLEETS_BY), fleets: {} };
  }
  return { source: 'none', url: '', hasViewerToken: false, hasControlToken: false, by: DEFAULT_FLEET_REQUESTER, fleets: {} };
}

/**
 * Saves the fleet connection. A token left out or empty keeps the stored one; `null` removes the control token.
 * Changing the address needs the viewer token again (and drops a control token not sent along), so a stored token is
 * never sent to an address it was not entered for. An empty address removes the setting (the environment applies again).
 */
export async function saveFleetSettings(input: FactoryFleetSettingsInput): Promise<FactoryFleetSettingsView> {
  if (!input || typeof input !== 'object') throw new FleetSettingsError('url', 'The fleet connection is missing.');
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  if (!rawUrl) {
    await saveItem(StorageKey.FACTORY_FLEETS, null);
    return readFleetSettings();
  }
  const url = checkFleetsUrl(rawUrl);
  if (!url) throw new FleetSettingsError('url', 'Use the fleet view server\'s address: http://127.0.0.1:<port>/v1/fleets, or an https address ending in /v1/fleets.');
  const tokenOf = (value: unknown, field: string): string | null | undefined => {
    if (value === undefined || value === '') return undefined;
    if (value === null) return null;
    if (typeof value !== 'string' || !TOKEN.test(value.trim())) throw new FleetSettingsError(field, 'A token is 32 to 256 letters, digits, _ or -.');
    return value.trim();
  };
  const viewer = tokenOf(input.viewerToken, 'viewerToken');
  const control = tokenOf(input.controlToken, 'controlToken');
  if (viewer === null) throw new FleetSettingsError('viewerToken', 'The viewer token is needed to read the fleets.');
  if (viewer && control && viewer === control) throw new FleetSettingsError('controlToken', 'The control token must differ from the viewer token.');
  const stored = await readStored();
  if (control && control === (viewer ?? (stored ? await reveal(stored.viewerToken) : null))) {
    throw new FleetSettingsError('controlToken', 'The control token must differ from the viewer token.');
  }
  const sameAddress = stored ? checkFleetsUrl(stored.url)?.href === url.href : false;
  const viewerToken = viewer ? await encryptApiKey(viewer) : sameAddress ? stored!.viewerToken : null;
  if (!viewerToken) throw new FleetSettingsError('viewerToken', 'Enter the viewer token for this address.');
  const controlToken = control === null ? null : control ? await encryptApiKey(control) : sameAddress ? stored!.controlToken ?? null : null;
  await saveItem<StoredFleetSettings>(StorageKey.FACTORY_FLEETS, {
    version: 1, url: url.href, viewerToken, controlToken,
    by: cleanBy(input.by ?? stored?.by), fleets: cleanFleetLinks(input.fleets ?? stored?.fleets),
  });
  return readFleetSettings();
}
