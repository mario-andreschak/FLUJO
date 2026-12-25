import type { MCPServerConfig } from '@/shared/types/mcp';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import { missingRequiredValues } from '@/utils/mcp/values';

export type AppConfig = MCPServerConfig;

/** How one app is doing, as a person sees it. */
export type AppState =
  | { kind: 'works' | 'sleeps' | 'starting' | 'off' }
  | { kind: 'signIn'; isAgain: boolean }
  | { kind: 'needsValues'; names: string[] }
  | { kind: 'broken'; reason?: string; output?: string; errorCode?: string };

/** Nothing is said about an app FLUJO has not asked yet. */
export function stateOf(app: AppConfig, status: AppStatus | undefined, isStarting: boolean): AppState | undefined {
  if (app.disabled) return { kind: 'off' };
  if (isStarting) return { kind: 'starting' };
  if (!status) return undefined;
  switch (status.status) {
    case 'connected': return { kind: 'works' };
    case 'connecting': return { kind: 'starting' };
    case 'disconnected': return { kind: 'sleeps' };
    case 'requires_authentication': {
      const names = missingRequiredValues(app);
      return names.length ? { kind: 'needsValues', names } : { kind: 'signIn', isAgain: 'oauthTokens' in app && app.oauthTokens !== undefined };
    }
    default: return { kind: 'broken', reason: status.message, output: status.stderrOutput, errorCode: status.errorCode };
  }
}

/** The person has something to do before the app works. */
export const isInTrouble = (state: AppState | undefined): state is Extract<AppState, { kind: 'signIn' | 'needsValues' | 'broken' }> =>
  state?.kind === 'signIn' || state?.kind === 'needsValues' || state?.kind === 'broken';

export const nameOfApp = (app: Pick<AppConfig, 'name' | 'shownName'>): string => app.shownName || app.name;

/** The app with this name, or the one that had it before it got a new one. */
export function appNamed(name: string | undefined, apps: readonly AppConfig[], newNames: Readonly<Record<string, string>>): AppConfig | undefined {
  if (name === undefined) return undefined;
  return apps.find(app => app.name === name) ?? appNamed(newNames[name], apps, newNames);
}

export const folderOf = (app: AppConfig): string => app.folder?.trim() ?? '';

/** Runs as a program on the computer of FLUJO, not somewhere else. */
export const runsHere = (app: AppConfig): boolean => app.transport === 'stdio';

export const addressOf = (app: AppConfig): string | undefined =>
  app.transport === 'stdio' ? undefined : app.transport === 'websocket' ? app.websocketUrl : app.serverUrl;
