import type { McpTroubleshootContext, McpTroubleshootPatch } from '@/shared/types/mcp/assistant';
import type { EnvVarValue } from '@/shared/types/mcp';
import { runsHere, type AppConfig } from './appFacts';
import type { AppChanges } from './appsStore';

const headersOf = (app: AppConfig) => 'headers' in app ? app.headers : undefined;

/** What an AI may see of an app that does not start: names, never a value. */
export function questionAbout(app: AppConfig, trouble: { reason?: string; output?: string }): Omit<McpTroubleshootContext, 'modelId'> {
  return {
    config: {
      name: app.name,
      transport: app.transport,
      ...('command' in app ? { command: app.command, args: app.args } : {}),
      ...('serverUrl' in app ? { serverUrl: app.serverUrl } : {}),
      ...('websocketUrl' in app ? { serverUrl: app.websocketUrl } : {}),
      rootPath: app.rootPath,
      envNames: Object.keys(app.env ?? {}),
      headerNames: Object.keys(headersOf(app) ?? {}),
      installCommand: app._installCommand,
      buildCommand: app._buildCommand,
    },
    error: trouble.reason,
    consoleOutput: trouble.output,
  };
}

const withNames = (values: Record<string, EnvVarValue> | undefined, names: readonly string[]) =>
  ({ ...Object.fromEntries(names.map(name => [name, { value: '', metadata: { isSecret: true } }])), ...values });

/** What an AI proposed, as changes to the app. New values are asked for, the AI never makes one up. */
export function changesFrom(app: AppConfig, patch: McpTroubleshootPatch): AppChanges {
  const { command, args, serverUrl, rootPath, installCommand, buildCommand, addEnvNames = [], addHeaderNames = [] } = patch;
  const asked = [...addEnvNames, ...addHeaderNames];
  return {
    ...(command === undefined ? {} : { command }),
    ...(args === undefined ? {} : { args }),
    ...(serverUrl === undefined ? {} : app.transport === 'websocket' ? { websocketUrl: serverUrl } : { serverUrl }),
    ...(rootPath === undefined ? {} : { rootPath }),
    ...(installCommand === undefined ? {} : { _installCommand: installCommand }),
    ...(buildCommand === undefined ? {} : { _buildCommand: buildCommand }),
    ...(addEnvNames.length ? { env: withNames(app.env, addEnvNames) } : {}),
    ...(addHeaderNames.length && !runsHere(app) ? { headers: withNames(headersOf(app), addHeaderNames) } : {}),
    ...(asked.length ? { requiredValues: [...new Set([...app.requiredValues ?? [], ...asked])] } : {}),
  } as AppChanges;
}
