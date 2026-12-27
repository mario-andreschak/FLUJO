import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import { APP_NEEDS_RIGHT, needsRightText, type AppForPeople, type AppForPeopleAnswer } from '@/shared/types/mcp/appUse';
import { resolveNonSecretGlobalVars } from '@/backend/utils/resolveGlobalVars';
import { answerAskedApp, appForEverybody, currentAdmin, isTeamWorkspace, nameOfPerson, openAppForEverybody, rememberAskedApp } from '../accounts/appsForEverybody';
import { assertHostAccess, mayStartHostProgram } from '../accounts/hostAccess';
import { loadAccountsForWork } from '../accounts/store';
import { serverRelayOf } from '../fleet/relayPaths';
import { relayedServerReachesAll } from '../fleet/relayTokens';
import { isInFolders, ownFolders } from '../projects/ownFolders';
import type { AcquireResult } from './mcpLeasePool';
import { serverLimitsEachCall, type ToolCallFolders } from './roots';
import { SHIPPED_MCP_SERVERS, shippedDescriptorForConfig, startsAsShipped, type ShippedMcpServerDescriptor } from './shippedServers';

/** Tools that only end what the same run began. Nobody needs a right to clean up. */
const ENDS_OWN_WORK = new Set(['release_owner', 'browser_release_owner']);

const reachesAll = ({ reaches }: ShippedMcpServerDescriptor) => reaches !== 'own-rights';

const shippedProgram = (config: MCPServerConfig) =>
  config.transport === 'stdio' && config.isolation === undefined ? shippedDescriptorForConfig(config) : undefined;

/** Whether an app here is one of FLUJO's own that reach every file of this computer. */
export function programReachesAll(config: MCPServerConfig): boolean {
  const app = shippedProgram(config);
  return app !== undefined && reachesAll(app);
}

/** What an admin opens for everybody: the app itself, whatever it is called here. Nothing for an app that does not reach every file of a computer. */
export async function wholeComputerApp(config: MCPServerConfig): Promise<string | undefined> {
  if (config.transport === 'stdio') return programReachesAll(config) ? shippedProgram(config)?.packageId : undefined;
  const relay = 'serverUrl' in config ? serverRelayOf(config.serverUrl) : null;
  if (!relay) return undefined;
  const isKnown = await relayedServerReachesAll(relay.machineId, relay.server);
  const reaches = isKnown ?? SHIPPED_MCP_SERVERS.some(app => reachesAll(app) && app.defaultName === relay.server);
  return reaches ? `${relay.machineId}/${relay.server}` : undefined;
}

/** Whether FLUJO can hold each use of this app to some folders. */
const keepsToFolders = (config: MCPServerConfig) =>
  shippedProgram(config)?.reaches === 'chosen-folders' && !(config.transport === 'stdio' && config.trustedHost !== undefined);

/** What the person this work is for may do with an app right now. */
type AppUse = { kind: 'all' } | { kind: 'own-files'; folders: string[] } | { kind: 'refused' };

const needsRight = ({ name }: MCPServerConfig): MCPServiceResponse & { error: string } => ({
  success: false, statusCode: 403, errorType: 'not-allowed', errorCode: APP_NEEDS_RIGHT, error: needsRightText(name),
});

/** The folders that lie within the limit an admin set for this app, or all of them without one. */
async function withinLimit(folders: string[], setting: unknown): Promise<string[]> {
  const text = await resolveNonSecretGlobalVars(setting && typeof setting === 'object' && 'value' in setting ? setting.value : setting);
  if (typeof text !== 'string' || !text.trim()) return folders;
  const limit = text.split(path.delimiter).map(folder => folder.trim()).filter(Boolean);
  const isWithin = await Promise.all(folders.map(folder => isInFolders(folder, limit)));
  return folders.filter((_, index) => isWithin[index]);
}

/**
 * Whoever started the program, each use is a question about the person it is for: the one who asks, the one who set an
 * automation up, or the owner of the workspace for work that knows nobody. Without the right to start programs an app
 * that reaches the whole computer does nothing until an admin opens it here; the file app keeps to the workspace's files.
 */
async function appUse(config: MCPServerConfig, chatFolders: () => Promise<ToolCallFolders>): Promise<AppUse> {
  const app = await wholeComputerApp(config);
  if (!app || await mayStartHostProgram() || (await appForEverybody(app))?.openedBy) return { kind: 'all' };
  await rememberAskedApp(app);
  if (!keepsToFolders(config)) return { kind: 'refused' };
  const { cwd } = await chatFolders();
  let folders = [...(cwd ? [cwd] : []), ...await ownFolders()];
  for (const name of shippedProgram(config)?.hostPathAccess?.environmentRootVariables ?? []) folders = await withinLimit(folders, config.env?.[name]);
  return folders.length > 0 ? { kind: 'own-files', folders } : { kind: 'refused' };
}

/**
 * The only folders whose files the person this work is for may read and change without an app, or nothing for somebody
 * who may go everywhere. What FLUJO shows of files follows the file app: the workspace's own and the project at hand.
 */
export async function onlyFoldersFor(project: string | undefined): Promise<string[] | undefined> {
  const fileApp = SHIPPED_MCP_SERVERS.find(({ reaches }) => reaches === 'chosen-folders')!;
  if (await mayStartHostProgram() || (await appForEverybody(fileApp.packageId))?.openedBy) return undefined;
  return [...(project ? [project] : []), ...await ownFolders()];
}

export interface AppLease extends AcquireResult {
  /** The answer in place of the app's own, for somebody who may not use it. */
  refusal?: MCPServiceResponse & { error: string };
  /** The only folders this use may touch. */
  ownFiles?: string[];
}

export interface AppUseRequest {
  tool?: string;
  /** The address of a file that is read as such, without a tool. */
  file?: string;
  chatFolders?: () => Promise<ToolCallFolders>;
}

function pathOf(address: string): string {
  try { return fileURLToPath(address); } catch { return ''; }
}

/**
 * Whether the person this work is for may start this app: FLUJO's own programs in the form FLUJO starts them, because
 * each use of them is asked about, and what an admin opened. Everything else needs the right to start programs.
 */
export async function assertMayStartApp(config: MCPServerConfig): Promise<void> {
  if (config.transport === 'stdio' && startsAsShipped(config)) return;
  const app = await wholeComputerApp(config);
  if (app && (await appForEverybody(app))?.openedBy) return;
  await assertHostAccess('local-mcp-server');
}

/** The one way to a running app: `acquire` is asked only for somebody who may use it. */
export async function leaseForPerson(
  config: MCPServerConfig | null, { tool, file, chatFolders = async () => ({}) }: AppUseRequest, acquire: () => Promise<AcquireResult>,
): Promise<AppLease> {
  if (!config || (tool !== undefined && ENDS_OWN_WORK.has(tool))) return acquire();
  const refuse = (): AppLease => {
    const answer = needsRight(config);
    return { success: false, error: answer.error, errorCode: answer.errorCode, refusal: answer };
  };
  const use = await appUse(config, chatFolders);
  if (use.kind === 'refused') return refuse();
  if (use.kind === 'own-files' && file?.startsWith('file:') && !await isInFolders(pathOf(file), use.folders)) return refuse();
  const acquired = await acquire();
  if (use.kind === 'all' || !acquired.lease) return acquired;
  if (serverLimitsEachCall(config, acquired.lease.client)) return { ...acquired, ownFiles: use.folders };
  acquired.lease.release();
  return refuse();
}

/** How the apps stand towards the people here, by name; nothing for an app they are told nothing about. */
export async function appsForPeople(configs: readonly MCPServerConfig[]): Promise<ReadonlyMap<string, AppForPeople>> {
  if ((await loadAccountsForWork()).mode === 'off') return new Map();
  const [admin, mayStart, isForTheTeam] = await Promise.all([currentAdmin(), mayStartHostProgram(), isTeamWorkspace()]);
  const found = await Promise.all(configs.map(async (config): Promise<[string, AppForPeople][]> => {
    const app = await wholeComputerApp(config);
    if (!app) return isForTheTeam && config.transport === 'stdio' && !shippedProgram(config) ? [[config.name, { isForTheTeam: true }]] : [];
    const entry = await appForEverybody(app);
    const askedBy = admin && !entry?.answered ? await nameOfPerson(entry?.askedBy) : undefined;
    return [[config.name, {
      use: mayStart || entry?.openedBy ? 'all' : keepsToFolders(config) ? 'own-files' : 'nothing',
      ...(entry?.openedBy ? { isOpen: true } : {}), ...(admin ? { mayOpen: true } : {}), ...(askedBy ? { askedBy } : {}),
    }]];
  }));
  return new Map(found.flat());
}

/** An admin opens an app that reaches the whole computer for everybody here, takes that back, or puts a question away. */
export async function answerForPeople(config: MCPServerConfig, answer: AppForPeopleAnswer): Promise<boolean> {
  const app = await wholeComputerApp(config);
  if (!app) return false;
  return answer === 'seen' ? answerAskedApp(app) : openAppForEverybody(app, answer === 'open');
}
