// Bringing the app list, and the values apps share, back from a backup.
import isEqual from 'lodash/isEqual';
import mapValues from 'lodash/mapValues';
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { EnvVarValue, MCPServerConfig } from '@/shared/types/mcp';
import { mergeRestoredVariables } from '@/backend/services/workspace/backupExport';
import { readTrashItems } from '@/backend/services/trash';
import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import { createLogger } from '@/utils/logger';
import { missingStart, plainMcpValues } from '@/utils/mcp/values';
import { currentAppNames, namedAt, withFreeName } from './appNames';
import { appsKeepingSharedValues, launchChangeRefused } from './launchChange';
import { settleNames } from './connectionNames';
import { repairBuiltInApps } from './shippedServerMigration';
import { withServerConfigTurn } from './serverConfigTurn';

const log = createLogger('backend/services/mcp/serverConfigRestore');

type StoredApp = Partial<MCPServerConfig> & Record<string, unknown>;

const isStoredApp = (value: unknown): value is StoredApp =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asConfig = (name: string, stored: StoredApp) => ({ transport: 'stdio', ...stored, name }) as MCPServerConfig;

/** How a person arranged an app. The rest of an app that is here, above all its keys, no backup knows better. */
const ARRANGED = ['folder', 'favorite', 'disabled', 'alwaysOn', 'maxConcurrency'];

/** What starts, or answers. A key belongs to this and to nothing else. */
const START = ['command', 'args', 'serverUrl', 'websocketUrl'];
const startsTheSame = (one: object, other: object) => isEqual(pick(one, START), pick(other, START));

type Values = Record<string, EnvVarValue>;

/** What was entered here stays. What is empty here comes from the backup, if it still belongs to the same program or address. */
function together(known: MCPServerConfig, archived: StoredApp): StoredApp {
  const { name: _name, ...app } = known;
  void _name;
  const isWithoutStart = missingStart(known) !== undefined;
  const all: StoredApp = { ...app, ...(isWithoutStart ? archived : pick(archived, ARRANGED)) };
  if (!isWithoutStart && !startsTheSame(known, archived)) return all;
  for (const place of ['env', 'headers']) {
    const [here, then] = [app, archived].map(from => (from as Record<string, unknown>)[place] as Values | undefined);
    if (!here) continue;
    const [entered, given] = [here, then].map(plainMcpValues);
    all[place] = { ...(isWithoutStart ? then : {}), ...mapValues(here, (value, name) => entered[name] || !given[name] ? value : then![name]) };
  }
  return all;
}

/**
 * Puts the apps of a backup together with those that are here: added ones stay, missing ones come back. A local app
 * that this person may not add or change stays as it is now, or stays away; the answer names those apps.
 */
export async function restoreServerConfigs(data: unknown, madeAt: number): Promise<{ keptAsIs: string[] }> {
  if (!isStoredApp(data)) throw new Error('Invalid apps');
  const keptAsIs: string[] = [];
  await withServerConfigTurn(async () => {
    const saved = new Map(Object.entries(await loadItem<Record<string, StoredApp>>(StorageKey.MCP_SERVERS, {})));
    const deleted = new Map((await readTrashItems<MCPServerConfig>({ kind: 'mcp-server' })).map(({ payload }) => [payload.name, payload] as const).reverse());
    const now = await currentAppNames(Object.keys(data), madeAt);
    const renamed = new Set(now.values());
    const others = () => [...[...saved].map(([name, stored]) => asConfig(name, stored)), ...deleted.values()];
    for (const [nameThen, entry] of Object.entries(data)) {
      if (!isStoredApp(entry)) continue;
      const { signedIn: _signedIn, ...then } = entry;
      void _signedIn;
      const inItsPlace = saved.get(nameThen);
      const isAnotherSince = inItsPlace !== undefined && namedAt(asConfig(nameThen, inItsPlace)) > madeAt
        && !missingStart(asConfig(nameThen, then)) && !startsTheSame(inItsPlace, then);
      const isNameOfAnother = !now.has(nameThen) && (renamed.has(nameThen) || isAnotherSince);
      const { name, ...archived } = isNameOfAnother ? withFreeName(asConfig(nameThen, then), others()) : { ...then, name: now.get(nameThen) ?? nameThen };
      const stored = saved.get(name);
      const here = stored && asConfig(name, stored);
      const known = here ?? deleted.get(name);
      const app = known ? together(known, archived) : archived;
      if (await launchChangeRefused(here, asConfig(name, app))) keptAsIs.push(name);
      else saved.set(name, app);
    }
    await saveItem(StorageKey.MCP_SERVERS, Object.fromEntries(saved));
    settleNames(new Set(saved.keys()));
  });
  await repairBuiltInApps().catch(error => log.warn('The next start repairs the built-in apps that came back', { error }));
  return { keptAsIs };
}

/** The apps of a new workspace that is brought in from elsewhere. A local app that this person may not add stays away; the answer names it. */
export async function appsToBringIn(data: unknown): Promise<{ apps: unknown; leftOutApps: string[] }> {
  if (!isStoredApp(data)) return { apps: data, leftOutApps: [] };
  const leftOutApps: string[] = [];
  for (const [name, app] of Object.entries(data)) {
    if (isStoredApp(app) && await launchChangeRefused(undefined, asConfig(name, app))) leftOutApps.push(name);
  }
  return { apps: omit(data, leftOutApps), leftOutApps };
}

/** Puts apps back as they were. */
export function putServerConfigs(apps: Readonly<Record<string, MCPServerConfig>>): Promise<void> {
  return withServerConfigTurn(async () => {
    const saved = { ...await loadItem<Record<string, StoredApp>>(StorageKey.MCP_SERVERS, {}), ...apps };
    await saveItem(StorageKey.MCP_SERVERS, saved);
    settleNames(new Set(Object.keys(saved)));
  });
}

/**
 * The shared values once a backup is back. A value a local app starts with stays
 * as it is now when this person may not change that app; the answer names those values.
 */
export async function restoredSharedValues(saved: SharedValues, archived: unknown): Promise<{ values: SharedValues; keptAsIs: string[] }> {
  const all = mergeRestoredVariables(saved, archived) as SharedValues;
  if ((await appsKeepingSharedValues(saved, all)).length === 0) return { values: all, keptAsIs: [] };
  const keptAsIs: string[] = [];
  let values = saved;
  for (const [name, value] of Object.entries(all).filter(([name, restored]) => !isEqual(saved[name], restored))) {
    const next = { ...values, [name]: value } as SharedValues;
    if ((await appsKeepingSharedValues(values, next)).length > 0) keptAsIs.push(name);
    else values = next;
  }
  return { values, keptAsIs };
}
