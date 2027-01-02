// Saving, renaming and deleting an MCP server config, and bringing its live connection in line with the change.
import { resolveEnvForSave, resolveHeadersForSave, resolveOAuthSecretForSave } from './serverConfigSave';
import { assertBundledFlujoWorkloadEffectCurrent, BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { maySeeStoredKeys } from '../accounts/workspaceAdminStep';
import { mayStartHostProgram } from '../accounts/hostAccess';
import { runWithoutAccountPrincipal } from '../accounts/context';
import { setTimeout } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createLogger } from "@/utils/logger";
import { isMcpTransport, MCP_TRANSPORT_INVALID } from './transportAdmission';
import { MCPServerConfig, MCPStreamableConfig, MCPSSEConfig, MCPServiceResponse } from "@/shared/types/mcp";
import { saveConfig } from "./config";
import { noteItemSave } from "@/backend/services/fleet/machineChanges";
import { withServerConfigTurn, type ServerConfigTurn } from "./serverConfigTurn";
import { mayRunBeside, pinServer, retireServer, unpinServer } from "./mcpLeasePool";
import { appCalled, formerNamesOf, freeNames, namesStillUsed, withFreeName } from "./appNames";
import type { PlaceFor } from "@/backend/services/trash";
import { forgetRetiringServer, retiringServerConfig } from "./retiringServers";
import { ALWAYS_ON_PIN, forgetRuntime, peekRuntime } from "./lifecycleCoordinator";
import { connectionGoesOnAs, connectionName, forgetName, isSameApp, laterNames } from "./connectionNames";
import { APP_CHANGED } from './unfinishedStart';
import { getManagedTrustedHost } from "./trustedHost";
import {
  hasMaskedStoredHeaders,
  hasStoredSecretHeaders,
  isSameMcpHeaderDestination,
  MCP_HEADER_DESTINATION_CHANGED,
  usesMcpHttpHeaders,
} from "@/utils/mcp/headerDestination";
import { McpRuntimeAuthorityRetirementError } from "./connection";
import { MCP_SIGN_IN_FIELDS } from '../sharedItems/secrets';
import { placeOfSignIn } from '../sharedValues/places';
import { launchChangeRefused } from './launchChange';
import { isResting } from './restingApps';
import { refusal } from '@/shared/refusal';
import { appGone } from './appRefusals';
import { hasNoProgramYet } from './startRefusal';
import { placesChosen } from '@/backend/services/sharedValues/agreedPlaces';

const log = createLogger('backend/services/mcp/serverConfigUpdate');

/** What saving, renaming and deleting a config uses from the MCP service. Registries are read when used. */
export type ServerConfigUpdateHost = {
  clients(): Map<string, Client>;
  connectionRetryAttempts(): Map<string, number>;
  stderrLogs(): Map<string, string[]>;
  lastConnectionError(): Map<string, string>;
  namedFailures(): Map<string, MCPServiceResponse>;
  loadServerConfigs(): Promise<MCPServerConfig[] | MCPServiceResponse>;
  getClient(serverName: string): Client | undefined;
  connectServer(configOrName: MCPServerConfig | string): Promise<MCPServiceResponse>;
  disconnectServer(serverName: string, options?: { onlyIf?: () => boolean; afterRunningCalls?: boolean }): Promise<MCPServiceResponse>;
  clearRetryTimer(serverName: string): void;
  notifyRootsChanged(serverName: string): void;
  /** Service methods so a test can replace them, as before the move. */
  ensureManagedServerRootDir(config: MCPServerConfig): Promise<void>;
  handleConnectionStateChange(serverName: string, config: MCPServerConfig): Promise<void>;
};

/**
 * A change is for a server that is there; only these add one.
 * `add`: add the server when none has this name.
 * `createOnly`: the same, but refuse a name already in use (409) instead of changing that server.
 * `addBeside`: always add a server; when its name is in use, it gets a free `name-2`, and what the person called it stays as `givenName`.
 * `beforeChange`: called when it is this save's turn; when it throws, nothing is saved.
 * `startsMeanwhile`: answers once the change is saved, also when the app takes long to start. Its status says how that ends.
 */
export type UpdateServerConfigOptions = {
  readonly add?: boolean;
  readonly createOnly?: boolean;
  readonly addBeside?: boolean;
  readonly beforeChange?: () => Promise<void>;
  readonly startsMeanwhile?: boolean;
};

/** Most apps run by then, and the answer comes with an app that works. */
const QUICK_START_MS = 1_000;

/** What a page adds to an app while showing it. None of it belongs to the saved config. */
const SHOWN_ONLY = ['shownName', 'status', 'error', 'stderrOutput', 'stdioOAuth', 'tools', 'path'];
const without = <T extends Partial<MCPServerConfig>>(fields: readonly string[], config: T) =>
  Object.fromEntries(Object.entries(config).filter(([field]) => !fields.includes(field))) as T;
/** Every app has these, so nobody can take them out. */
const ALWAYS_THERE: ReadonlySet<string> = new Set(['name', 'transport', 'disabled', 'env']);
const withoutShownState = <T extends Partial<MCPServerConfig>>(config: T) => without(SHOWN_ONLY, config);

const signsInElsewhere = (saved: MCPServerConfig, next: object) =>
  'serverUrl' in saved && placeOfSignIn({ ...saved, ...next }).address !== placeOfSignIn(saved).address;

/** They change nothing about what starts an app or how it is reached, so an app that rests goes on resting. */
const NEEDS_NO_START = new Set([
  'name', 'givenName', 'nameSince', 'formerNames', 'folder', 'favorite', 'icons', 'source', 'installedByItself', 'requiredValues', '_installCommand', '_buildCommand', 'roots', 'sampling', 'elicitation',
  'enableMcpApps', 'enableMcpSkills', 'exposeAsMcpServer', 'maxConcurrency', 'toolParameterPresets', 'alwaysOn',
]);

const needsStart = (updates: Partial<MCPServerConfig>) => !Object.keys(updates).every((field) => NEEDS_NO_START.has(field));

const startsDifferently = (before: MCPServerConfig, after: MCPServerConfig) =>
  (Object.keys({ ...before, ...after }) as (keyof MCPServerConfig)[])
    .some((field) => !NEEDS_NO_START.has(field) && !isDeepStrictEqual(before[field], after[field]));

/**
 * An attempt that began before the change knows the app as it was, so another one follows it. An app that is still
 * trying to start gives up at once; one that runs is only looked at, and that ends by itself.
 */
async function endOutdatedStart(host: ServerConfigUpdateHost, before: MCPServerConfig, after: MCPServerConfig): Promise<void> {
  const runtime = peekRuntime(after.name);
  if (!runtime?.connectPromise || !startsDifferently(before, after)) return;
  runtime.endConnect?.abort(APP_CHANGED);
  if (!host.getClient(after.name)) await host.disconnectServer(after.name);
}

/**
 * Update an MCP server configuration. A field that is `null` in `updates` is taken out.
 */
export async function updateServerConfig(
  host: ServerConfigUpdateHost,
  serverName: string,
  updates: Partial<MCPServerConfig>,
  options: UpdateServerConfigOptions = {},
): Promise<MCPServerConfig | MCPServiceResponse> {
  if (Object.prototype.hasOwnProperty.call(updates, 'transport') && !isMcpTransport(updates.transport)) {
    return { success: false, error: MCP_TRANSPORT_INVALID, statusCode: 400 };
  }
  log.debug(`updateServerConfig: Entering method for server ${serverName}`);

  await leaveNameToAnotherApp(updates.name ?? serverName);

  const saved = await withServerConfigTurn(async (turn) => {
    await options.beforeChange?.();
    return saveUpdate(host, serverName, updates, options, turn);
  });
  if (!('updatedConfig' in saved)) return saved;
  serverName = saved.config.name;
  const { config, updatedConfig, isRename, effectiveRootsChanged, startsAgainWithNewName } = saved;
  forgetRetiringServer(updatedConfig.name);

  const connectAsSaved = async () => {
    const connecting = host.handleConnectionStateChange(updatedConfig.name, updatedConfig);
    if (!options.startsMeanwhile) return connecting;
    connecting.catch((error: unknown) => log.warn(`Saved ${updatedConfig.name}, but could not start it`, error));
    await Promise.race([connecting, setTimeout(QUICK_START_MS, undefined, { ref: false })]);
  };

  // Remote and Registry package servers have no clone step, so create their
  // managed root explicitly. A failure here must never block the config update.
  await host.ensureManagedServerRootDir(updatedConfig);

  if (isRename) await (await import('./serverRename')).followServerRenames();

  if (isRename && startsAgainWithNewName) {
    // Approvals of protected, isolated and trusted apps are given to a name, so such an app begins again under the new one.
    // FLUJO itself starts it when the person renaming it may not.
    const runtime = peekRuntime(updatedConfig.name);
    const wasRunning = host.clients().has(updatedConfig.name) || runtime?.connectPromise !== undefined;
    if (wasRunning) {
      runtime?.endConnect?.abort(APP_CHANGED);
      const disconnected = await host.disconnectServer(updatedConfig.name, { afterRunningCalls: mayRunBeside(serverName, config) });
      if (!disconnected.success && disconnected.errorType === 'mcp-authority-retirement') {
        throw new McpRuntimeAuthorityRetirementError([], 'MCP authority retirement remains uncertain.');
      }
    }
    const startedByFlujo = wasRunning && updatedConfig.transport === 'stdio' && !(await mayStartHostProgram());
    if (wasRunning || needsStart(updates)) await (startedByFlujo ? runWithoutAccountPrincipal(connectAsSaved) : connectAsSaved());
  } else if (!Object.keys(updates).every((field) => field === 'name') && (host.getClient(updatedConfig.name) || needsStart(updates))) {
    await endOutdatedStart(host, config, updatedConfig);
    await connectAsSaved();
  }

  if (isRename || (config.alwaysOn === true) !== (updatedConfig.alwaysOn === true)) {
    unpinServer(serverName, ALWAYS_ON_PIN);
    if (updatedConfig.alwaysOn === true) {
      pinServer(updatedConfig.name, ALWAYS_ON_PIN);
      if (!updatedConfig.disabled) void host.connectServer(updatedConfig.name);
    }
  }

  if (effectiveRootsChanged) {
    host.notifyRootsChanged(updatedConfig.name);
  }

  log.info(
    `updateServerConfig: Successfully updated config for ${serverName}${isRename ? ` (renamed to ${updatedConfig.name})` : ""}`,
  );
  return updatedConfig;
}

/** Whatever still uses the name follows the app that had it, before another app can get it. */
async function leaveNameToAnotherApp(name: string): Promise<void> {
  if ((await namesStillUsed()).some(({ from }) => from === name)) await (await import('./serverRename')).followServerRenames();
}

type SavedUpdate = { config: MCPServerConfig; updatedConfig: MCPServerConfig; isRename: boolean; effectiveRootsChanged: boolean; startsAgainWithNewName: boolean };

/** Another app may still run that began under this name. It closes after its calls, so that nobody takes one for the other. */
async function freeForAnotherApp(host: ServerConfigUpdateHost, name: string): Promise<void> {
  const stillCalledSo = connectionName(name) === name ? laterNames(name).at(-1) : undefined;
  if (stillCalledSo) {
    const isAlwaysOn = peekRuntime(name)?.pins.has(ALWAYS_ON_PIN);
    await host.disconnectServer(stillCalledSo, { afterRunningCalls: true });
    forgetRuntime(name);
    laterNames(name).forEach(forgetName);
    if (isAlwaysOn) {
      pinServer(stillCalledSo, ALWAYS_ON_PIN);
      void host.connectServer(stillCalledSo);
    }
  }
  forgetName(name);
}

/** Read the app list, apply this update and save it, all in one turn so no other save is lost. */
async function saveUpdate(
  host: ServerConfigUpdateHost,
  serverName: string,
  updates: Partial<MCPServerConfig>,
  options: UpdateServerConfigOptions,
  turn: ServerConfigTurn,
): Promise<SavedUpdate | MCPServiceResponse> {
  updates = withoutShownState(updates);
  const takenOut = Object.entries(updates).filter(([, value]) => value === null).map(([field]) => field);
  updates = without(takenOut, updates);
  delete updates.givenName;
  delete updates.formerNames;
  delete updates.nameSince;

  // Load all configs from storage
  const configsResult = await host.loadServerConfigs();
  if (!Array.isArray(configsResult)) {
    log.warn(
      `updateServerConfig: Failed to load configs:`,
      configsResult.error,
    );
    return { ...configsResult, statusCode: configsResult.statusCode ?? 500 };
  }

  const configs = configsResult;
  if (options.addBeside && updates.name) {
    Object.assign(updates, freeNames(updates.name, configs));
    serverName = updates.name;
  }
  const mayAdd = Boolean(options.add || options.createOnly || options.addBeside);
  let config = mayAdd ? configs.find((c) => c.name === serverName) : appCalled(configs, serverName);
  if (config && config.name !== serverName) {
    // It was renamed since. Only a third name in this change is a new one.
    if (updates.name === serverName) delete updates.name;
    serverName = config.name;
  }
  const isNew = !config;
  if (options.createOnly && config) {
    return { success: false, ...refusal('app-name-taken', `Server "${serverName}" already exists`, { name: serverName }), statusCode: 409 };
  }

  // A rename arrives as a PUT whose path is the CURRENT (old) name and whose body
  // carries a different `name`. Detect it up front: the storage swap below already
  // re-keys the entry, but the live connection and per-name state are still keyed by
  // the old name and must be migrated explicitly (see the connection handling at the
  // end of this method).
  const takesItsAddress = config?.givenName !== undefined && Object.keys(updates).length === 1;
  if (config?.givenName && updates.name === config.givenName) delete updates.name;
  const isNamedAnew = !!config && typeof updates.name === "string" && (updates.name !== serverName || takesItsAddress);
  if (isNamedAnew) Object.assign(updates, freeNames(updates.name!, configs.filter(c => c !== config)));
  const isRename = isNamedAnew && updates.name !== serverName;
  if (isRename) updates.formerNames = formerNamesOf(config!, { until: Date.now(), stillUsed: true });

  if (!config && updates.name && mayAdd) {
    // New HTTP servers must not inherit the stdio launch surface.
    log.info(
      `updateServerConfig: Creating new server config for ${updates.name}`,
    );
    const remote = updates.transport === 'streamable' || updates.transport === 'sse';
    const created: MCPServerConfig = {
      name: updates.name,
      nameSince: Date.now(),
      ...(remote ? {
        transport: updates.transport as 'streamable' | 'sse',
        serverUrl: (updates as Partial<MCPStreamableConfig | MCPSSEConfig>).serverUrl ?? '',
      } : { transport: 'stdio' as const, command: '', args: [], _buildCommand: '', _installCommand: '' }),
      env: {},
      disabled: false,
      _buildCommand: '',
      _installCommand: '',
      rootPath: "",
    };
    configs.push(created);
    config = created;
  } else if (!config) {
    log.warn(`updateServerConfig: Server ${serverName} not found`);
    return { success: false, ...appGone(serverName), statusCode: 404 };
  }

  // Partial edits also inherit old headers when the field is omitted. Neither that
  // inheritance nor a masked-header restore may move saved secrets to a new endpoint.
  const incomingHeaders = (updates as Partial<MCPSSEConfig | MCPStreamableConfig>).headers;
  const existingHeaders = (config as MCPSSEConfig | MCPStreamableConfig).headers;
  const reusesSavedHeaders = incomingHeaders === undefined
    ? hasStoredSecretHeaders(existingHeaders)
    : hasMaskedStoredHeaders(incomingHeaders, existingHeaders);
  const nextDestination = { ...config, ...updates };
  if (
    reusesSavedHeaders &&
    (usesMcpHttpHeaders(config) || usesMcpHttpHeaders(nextDestination)) &&
    !isSameMcpHeaderDestination(nextDestination, config)
  ) {
    return { success: false, error: MCP_HEADER_DESTINATION_CHANGED, statusCode: 400 };
  }

  const keepsAppSecret = isNew || !signsInElsewhere(config, nextDestination) || await maySeeStoredKeys();

  // Encrypt all credential updates before saving or changing a live connection.
  // Bindings remain references and are resolved/decrypted at connect time.
  updates = { ...updates };
  try {
    if (updates.env !== undefined) {
      updates.env = await resolveEnvForSave(updates.env, config.env);
    }
    const incomingSecret = (updates as Partial<MCPStreamableConfig>).oauthClientSecret;
    if (incomingSecret !== undefined) {
      const existingSecret = (config as MCPStreamableConfig).oauthClientSecret;
      (updates as Partial<MCPStreamableConfig>).oauthClientSecret =
        await resolveOAuthSecretForSave(incomingSecret, keepsAppSecret ? existingSecret : undefined);
    }

    if (incomingHeaders !== undefined) {
      (updates as Partial<MCPSSEConfig | MCPStreamableConfig>).headers =
        await resolveHeadersForSave(incomingHeaders, existingHeaders);
    }
  } catch {
    // Do not log the original error: encryption failures may contain credential input.
    return { success: false, error: "Failed to encrypt MCP credentials; configuration was not saved" };
  }

  // Update the config with the protected values.
  const left = [
    ...(isNew || isSameMcpHeaderDestination(nextDestination, config) ? [] : MCP_SIGN_IN_FIELDS),
    ...(keepsAppSecret ? [] : ['oauthClientSecret']),
    ...takenOut.filter(field => !ALWAYS_THERE.has(field)),
  ];
  const updatedConfig = { ...without(left, withoutShownState(config)), ...updates } as MCPServerConfig;
  const refused = await launchChangeRefused(config, updatedConfig);
  if (refused) return refused;

  // Did this update change the server's effective roots (configured roots list or the
  // rootPath default that roots/list falls back to)? Roots never trigger a client
  // rebuild (issue 46), so a connected server is told about the change via
  // notifications/roots/list_changed after the update is applied below.
  const effectiveRootsChanged =
    JSON.stringify((config as { roots?: string[] }).roots ?? []) !==
      JSON.stringify((updatedConfig as { roots?: string[] }).roots ?? []) ||
    (config.rootPath ?? "") !== (updatedConfig.rootPath ?? "");

  // Find and update the config in the array
  const index = configs.findIndex((c) => c.name === serverName);
  if (index !== -1) {
    configs[index] = updatedConfig;
  } else if (updatedConfig.name) {
    // This is a new config
    configs.push(updatedConfig);
  }

  // Save all configs to storage
  await assertBundledFlujoWorkloadEffectCurrent();
  if (isNew || (isRename && !isSameApp(serverName, updatedConfig.name))) await freeForAnotherApp(host, updatedConfig.name);
  const startsAgainWithNewName = isRename && (!mayRunBeside(serverName, config) || config.trustedHost !== undefined
    || getManagedTrustedHost(host.getClient(serverName)?.transport) !== undefined);
  if (isRename) connectionGoesOnAs(serverName, updatedConfig.name);
  const saveResult = await saveConfig(
    new Map(configs.map((c) => [c.name, c])),
    turn,
  );
  if (!saveResult.success) {
    if (isRename) forgetName(updatedConfig.name);
    log.warn(
      `updateServerConfig: Failed to save config for ${serverName}:`,
      saveResult.error,
    );
    return saveResult;
  }
  await placesChosen({ apps: isNew ? [] : [config] }, { apps: [updatedConfig] });
  await noteItemSave('app', {
    itemId: updatedConfig.name, name: updatedConfig.name, before: isNew ? null : config, after: updatedConfig,
    ...(isRename ? { renamedFrom: serverName } : {}),
  });

  return { config, updatedConfig, isRename, effectiveRootsChanged, startsAgainWithNewName };
}

/**
 * Handle connection state changes when a server config is updated
 *
 * This function is called after a server config is updated in storage.
 * It manages the connection state based on the updated config:
 * - If the server is enabled (disabled=false), it attempts to connect it
 * - If the server is disabled (disabled=true), it disconnects it if currently connected
 *
 * Note: This function does not affect whether the config update itself was successful.
 * The config update can succeed even if the server fails to connect with the new config.
 * This separation allows users to fix configuration issues without being blocked by
 * connection failures.
 */
export async function handleConnectionStateChange(
  host: ServerConfigUpdateHost,
  serverName: string,
  config: MCPServerConfig,
): Promise<void> {
  log.debug(
    `handleConnectionStateChange: Entering method for server ${serverName}`,
  );

  // Its files change right now. Whoever changes them starts it afterwards, with the settings it has then.
  if (!config.disabled && await isResting(config)) return;

  // Global-aware: the live client may exist only in the shared recovery map
  // (owned by another module instance). A local clients.has() check would
  // miss it and skip the "re-apply config to connected server" path that a PAT/
  // header edit needs to rebuild the connection.
  const isCurrentlyConnected = !!host.getClient(serverName);
  const shouldBeConnected = !config.disabled;

  if (isCurrentlyConnected && !shouldBeConnected) {
    // If server should be disabled, disconnect it
    log.info(
      `handleConnectionStateChange: Disconnecting disabled server ${serverName}`,
    );
    try {
      const disconnected = await host.disconnectServer(serverName);
      if (!disconnected.success && disconnected.errorType === 'mcp-authority-retirement') {
        throw new McpRuntimeAuthorityRetirementError([], 'MCP authority retirement remains uncertain.');
      }
    } catch (error) {
    if (error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError) throw error;
      log.warn(
        `handleConnectionStateChange: Failed to disconnect server ${serverName} during update:`,
        error,
      );
    }
  } else if (!isCurrentlyConnected && shouldBeConnected) {
    if (hasNoProgramYet(config)) return;
    // If the server should be enabled but isn't connected, connect it
    log.info(
      `handleConnectionStateChange: Connecting previously disabled server ${serverName}`,
    );
    await host.connectServer(config);
  } else if (isCurrentlyConnected && shouldBeConnected) {
    // Server stays enabled, but its config may have changed (command, args, env,
    // URL, auth material...). Re-run connectServer: shouldRecreateClient rebuilds the
    // connection only when something meaningful actually changed (otherwise it's a
    // cheap no-op). Roots changes alone never rebuild (issue 46) — they are announced
    // via notifications/roots/list_changed by updateServerConfig instead.
    log.info(
      `handleConnectionStateChange: Re-applying config to connected server ${serverName}`,
    );
    await host.connectServer(config);
  } else if (!shouldBeConnected) {
    // If server should be disabled, also clear any pending retry timers
    log.info(
      `handleConnectionStateChange: Clearing retry timers for disabled server ${serverName}`,
    );
    host.clearRetryTimer(serverName);
    host.connectionRetryAttempts().delete(serverName);
  }
}

/**
 * Remove a saved MCP server config and its live connection. The service's
 * deleteServerConfig is this raw removal; people delete through
 * deleteMcpServerAndMoveUses (serverDeletion.ts).
 */
export async function removeServerConfig(host: ServerConfigUpdateHost, serverName: string, beforeChange?: () => Promise<void>): Promise<MCPServiceResponse> {
  log.debug(`deleteServerConfig: Entering method for server ${serverName}`);

  const removal = await withServerConfigTurn(async (turn) => {
    await beforeChange?.();
    const configsResult = await host.loadServerConfigs();
    if (!Array.isArray(configsResult)) {
      log.warn(`deleteServerConfig: Failed to load configs:`, configsResult.error);
      return { saveResult: configsResult, close: undefined, removed: undefined };
    }
    const configs = configsResult;
    const index = configs.findIndex((config) => config.name === serverName);
    if (index === -1) {
      log.warn(`deleteServerConfig: Server ${serverName} not found in configs`);
      return { saveResult: { success: false, ...appGone(serverName) }, close: undefined, removed: undefined };
    }
    const [removed] = configs.splice(index, 1);
    log.debug(`deleteServerConfig: Saving updated configs after deleting ${serverName}`);
    await assertBundledFlujoWorkloadEffectCurrent();
    const close = retireServer(host, removed, async () => {
      const { releaseServerFiles } = await import('./serverDeletion');
      await releaseServerFiles(removed);
    });
    const saveResult = await saveConfig(new Map(configs.map((c) => [c.name, c])), turn);
    if (saveResult.success) {
      await placesChosen({ apps: [removed] }, {});
      await noteItemSave('app', { itemId: serverName, name: serverName, before: removed, after: null });
    }
    return { saveResult, close, removed };
  });
  const { saveResult, close, removed } = removal;
  if (!close || !removed) return saveResult;

  if (saveResult.success) {
    log.info(`deleteServerConfig: Successfully deleted server ${serverName}`);
    unpinServer(serverName, ALWAYS_ON_PIN);
    await close();
    return { ...saveResult, data: removed };
  } else {
    forgetRetiringServer(serverName);
    log.warn(
      `deleteServerConfig: Error saving configs after deleting ${serverName}:`,
      saveResult.error,
    );
  }

  return saveResult;
}

/** Brings a deleted app back. */
export async function restoreServerConfig(host: ServerConfigUpdateHost, deleted: MCPServerConfig, placeFor: PlaceFor): Promise<string> {
  await leaveNameToAnotherApp(deleted.name);
  const restored = await withServerConfigTurn(async (turn) => {
    const configs = await host.loadServerConfigs();
    if (!Array.isArray(configs)) throw new Error(configs.error);
    const inUse = (wanted: string) => configs.find((app) => app.name === wanted);
    const free = withFreeName(deleted, configs);
    const { id: name, isThere } = await placeFor(free.name, (wanted) => Boolean(inUse(wanted)));
    if (isThere) return inUse(name) ?? free;
    const config = { ...free, name };
    if (!retiringServerConfig(name)) await freeForAnotherApp(host, name);
    const saved = await saveConfig(new Map([...configs, config].map((c) => [c.name, c])), turn);
    if (!saved.success) throw new Error(saved.error);
    await noteItemSave('app', { itemId: name, name, before: null, after: config });
    return config;
  });
  forgetRetiringServer(restored.name);
  if (restored.alwaysOn) pinServer(restored.name, ALWAYS_ON_PIN);
  const { resumeRestoredInstallation } = await import('./appInstallations');
  if (!await resumeRestoredInstallation(restored)) {
    await handleConnectionStateChange(host, restored.name, restored)
      .catch((error: unknown) => log.warn(`Brought ${restored.name} back, but could not start it yet`, error));
  }
  return restored.name;
}
