import { appCalled, type MCPServerConfig } from '@/shared/types/mcp/mcp';
import { machineOfAppRelayUrl } from '@/shared/fleetModels';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accountRules';
import { isInstalling, type AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import type { AppAway } from '@/shared/types/mcp/missingApp';
import { waitingValueIn } from '@/shared/types/valuePlaces';
import { missingRequiredValues, missingStart } from '@/utils/mcp/values';

export type AppConfig = MCPServerConfig;

/** How one app is doing, as a person sees it. */
export type AppState = {
  /** What is said about it while its machine cannot be reached. */
  awayText?: string;
} & (
  | { kind: 'works' | 'sleeps' | 'starting' | 'off' | 'startUnknown' | 'noAddress' }
  /** Without a step it waits until others are finished. */
  | { kind: 'installing'; step?: AppInstallation['step']; isInUse?: boolean }
  | { kind: 'notInstalled'; isUpdate: boolean; hasFailed: boolean; isGone?: boolean; needsFile?: boolean }
  | { kind: 'signIn'; isAgain: boolean }
  | { kind: 'needsValues'; names: string[] }
  /** A shared value may not go to its address yet. It starts by itself after the yes. */
  | { kind: 'waitsForYes'; value: string; name: string; address: string }
  | { kind: 'broken'; reason?: string; output?: string; errorCode?: string; away?: AppAway });

export type BrokenState = Extract<AppState, { kind: 'broken' }>;

/** Nothing is said about an app FLUJO has not asked yet. */
export function stateOf(app: AppConfig, status: AppStatus | undefined, isStarting: boolean): AppState | undefined {
  const installation = status?.installation;
  if (installation && isInstalling(installation)) return { kind: 'installing', step: installation.state === 'waiting' ? undefined : installation.step, isInUse: installation.isInUse };
  if (installation?.needsInstall) {
    const { kind, state, isGone, needsFile } = installation;
    return { kind: 'notInstalled', isUpdate: kind === 'update', hasFailed: state === 'failed', isGone, needsFile };
  }
  if (app.disabled) return { kind: 'off' };
  const missing = missingStart(app);
  if (missing) return { kind: missing === 'start' ? 'startUnknown' : 'noAddress' };
  if (isStarting) return { kind: 'starting' };
  if (!status) return undefined;
  switch (status.status) {
    case 'connected': return { kind: 'works' };
    case 'connecting': return { kind: 'starting' };
    case 'disconnected': return { kind: 'sleeps' };
    case 'requires_authentication': {
      const names = status.waitsFor ?? missingRequiredValues(app);
      return names.length ? { kind: 'needsValues', names } : { kind: 'signIn', isAgain: 'oauthTokens' in app && app.oauthTokens !== undefined };
    }
    default: {
      const waiting = waitingValueIn(status.message ?? '');
      return waiting ? { kind: 'waitsForYes', ...waiting }
        : { kind: 'broken', reason: status.message, output: status.stderrOutput, errorCode: status.errorCode, away: status.away };
    }
  }
}

/** It does not run, and the person may not start programs on the computer of FLUJO. */
export const isForOthersToStart = (state: AppState | undefined): boolean => state?.kind === 'broken' && state.errorCode === HOST_ACCESS_REQUIRED;

/** The person has something to do before the app works. */
export const isInTrouble = (state: AppState | undefined): boolean =>
  state !== undefined && ['signIn', 'needsValues', 'waitsForYes', 'broken', 'notInstalled', 'startUnknown', 'noAddress'].includes(state.kind);

/** The machine an app of another one runs on. */
export const machineOfApp = (app: AppConfig): string | null => 'serverUrl' in app ? machineOfAppRelayUrl(app.serverUrl) : null;

export const nameOfApp = (app: Pick<AppConfig, 'name' | 'shownName'>): string => app.shownName || app.name;

/** The app with this name, or the one that had it before it got a new one. */
export function appNamed(
  name: string | undefined,
  apps: readonly AppConfig[],
  newNames: Readonly<Record<string, string>>,
  seen: ReadonlySet<string> = new Set(),
): AppConfig | undefined {
  if (name === undefined || seen.has(name)) return undefined;
  const next = newNames[name];
  return apps.find(app => app.name === name)
    ?? (next ? appNamed(next, apps, newNames, new Set([...seen, name])) : undefined)
    ?? appCalled(apps, name);
}

export const folderOf = (app: AppConfig): string => app.folder?.trim() ?? '';

/** Runs as a program on the computer of FLUJO, not somewhere else. */
export const runsHere = (app: AppConfig): boolean => app.transport === 'stdio';

export const addressOf = (app: AppConfig): string | undefined =>
  app.transport === 'stdio' ? undefined : app.transport === 'websocket' ? app.websocketUrl : app.serverUrl;
