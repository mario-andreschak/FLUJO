// Saving, renaming and deleting an MCP server config, and bringing its live connection in line with the change.
import { resolveEnvForSave, resolveHeadersForSave, resolveOAuthSecretForSave } from './serverConfigSave';
import { assertBundledFlujoWorkloadEffectCurrent, BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { maySeeStoredKeys } from '../accounts/workspaceAdminStep';
import { mayStartHostProgram } from '../accounts/hostAccess';
import { runWithoutAccountPrincipal } from '../accounts/context';
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createLogger } from "@/utils/logger";
import { isMcpTransport, MCP_TRANSPORT_INVALID } from './transportAdmission';
import { MCPServerConfig, MCPStreamableConfig, MCPSSEConfig, MCPServiceResponse } from "@/shared/types/mcp";
import { freeName } from '@/shared/apiNames';
import { saveConfig } from "./config";
import { noteItemSave } from "@/backend/services/fleet/machineChanges";
import { withServerConfigTurn, type ServerConfigTurn } from "./serverConfigTurn";
import { mayRunBeside, pinServer, retireServer, unpinServer } from "./mcpLeasePool";
import { rememberServerRename } from "./renamedServers";
import { forgetRetiringServer } from "./retiringServers";
import { ALWAYS_ON_PIN, peekRuntime } from "./lifecycleCoordinator";
import { moveToolCount } from "./toolCounts";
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
import { placesChosen } from '@/backend/services/sharedValues/agreedPlaces';

const log = createLogger('backend/services/mcp/serverConfigUpdate');

/** What saving, renaming and deleting a config uses from the MCP service. Registries are read when used. */
export type ServerConfigUpdateHost = {
  clients(): Map<string, Client>;
  connectionRetryAttempts(): Map<string, number>;
  stderrLogs(): Map<string, string[]>;
  lastConnectionError(): Map<string, string>;
  approvalFailures(): Map<string, MCPServiceResponse>;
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
 * `createOnly`: refuse a name already in use (409) instead of changing that server.
 * `addBeside`: always add a server; when its name is in use, it gets a free `name-2` and keeps the person's name as `givenName`.
 */
export type UpdateServerConfigOptions = { readonly createOnly?: boolean; readonly addBeside?: boolean };

/** Agents and other programs address a server by `name`, so that one stays unique while people name servers as they like. */
function freeNames(asked: string, others: readonly MCPServerConfig[]): Pick<MCPServerConfig, 'name' | 'givenName'> {
  const taken = new Set(others.map(config => config.name.toLowerCase()));
  const name = freeName(asked, candidate => taken.has(candidate.toLowerCase()));
  return { name, givenName: name === asked ? undefined : asked };
}

/** What a page adds to an app while showing it. None of it belongs to the saved config. */
const SHOWN_ONLY = ['shownName', 'status', 'error', 'stderrOutput', 'stdioOAuth', 'tools', 'path'];
const without = <T extends Partial<MCPServerConfig>>(fields: readonly string[], config: T) =>
  Object.fromEntries(Object.entries(config).filter(([field]) => !fields.includes(field))) as T;
const withoutShownState = <T extends Partial<MCPServerConfig>>(config: T) => without(SHOWN_ONLY, config);

const signsInElsewhere = (saved: MCPServerConfig, next: object) =>
  'serverUrl' in saved && placeOfSignIn({ ...saved, ...next }).address !== placeOfSignIn(saved).address;

/** They change nothing about what starts an app or how it is reached, so an app that rests goes on resting. */
const NEEDS_NO_START = new Set([
  'name', 'folder', 'favorite', 'icons', 'source', 'installedByItself', 'requiredValues', '_installCommand', '_buildCommand', 'roots', 'sampling', 'elicitation',
  'enableMcpApps', 'enableMcpSkills', 'exposeAsMcpServer', 'maxConcurrency', 'toolParameterPresets', 'alwaysOn',
]);

const needsStart = (updates: Partial<MCPServerConfig>) => !Object.keys(updates).every((field) => NEEDS_NO_START.has(field));

/**
 * Update an MCP server configuration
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

  const saved = await withServerConfigTurn(turn => saveUpdate(host, serverName, updates, options, turn));
  if (!('updatedConfig' in saved)) return saved;
  const { config, updatedConfig, isRename, effectiveRootsChanged } = saved;
  forgetRetiringServer(updatedConfig.name);

  // Remote and Registry package servers have no clone step, so create their
  // managed root explicitly. A failure here must never block the config update.
  await host.ensureManagedServerRootDir(updatedConfig);

  if (isRename) {
    rememberServerRename(serverName, updatedConfig.name);
    // Flow nodes persist MCP bindings by server name (`properties.boundServer`).
    // Once the config has been safely re-keyed, cascade the rename through every
    // saved flow so those references do not become dangling. Keep this import lazy:
    // the execution/flow layer already depends on MCPService, and a static import
    // here would introduce a module-initialization cycle.
    try {
      const { flowService } = await import("@/backend/services/flow");
      const migration = await flowService.migrateMcpServerReferences(
        serverName,
        updatedConfig.name,
      );
      if (!migration.success) {
        log.warn(
          `updateServerConfig: Server rename succeeded, but some flow references could not be migrated`,
          migration,
        );
      } else if (migration.migratedReferences > 0) {
        log.info(
          `updateServerConfig: Migrated ${migration.migratedReferences} MCP reference(s) across ${migration.migratedFlows} flow(s)`,
        );
      }
    } catch (error) {
    if (error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError) throw error;
      // The config rename is already durable at this point. Do not report the
      // entire rename as failed (which would make a retry address the vanished old
      // name), but retain a high-signal log if flow persistence was unavailable.
      log.warn(
        `updateServerConfig: Server rename succeeded, but flow-reference migration failed`,
        error,
      );
    }
  }

  // Handle connection state based on config changes.
  if (isRename) {
    // The server now lives under a new name. Tear down everything still keyed by the
    // OLD name — the live client (and its child process), retry timers, captured
    // stderr and the last connection error — so the rename doesn't leak a dangling
    // process or surface stale status under the old name. Then drive the connection
    // under the NEW name. One that is just starting does so under the old name too.
    const wasRunning = host.clients().has(serverName) || peekRuntime(serverName)?.connectPromise !== undefined;
    if (wasRunning) {
      const disconnected = await host.disconnectServer(serverName, { afterRunningCalls: mayRunBeside(serverName, config) });
      if (!disconnected.success && disconnected.errorType === 'mcp-authority-retirement') {
        throw new McpRuntimeAuthorityRetirementError([], 'MCP authority retirement remains uncertain.');
      }
    } else {
      host.clearRetryTimer(serverName);
      host.connectionRetryAttempts().delete(serverName);
    }
    const startsAgain = wasRunning || needsStart(updates);
    const moveState = <State>(states: Map<string, State>) => {
      const state = states.get(serverName);
      states.delete(serverName);
      if (state !== undefined && !startsAgain) states.set(updatedConfig.name, state);
    };
    moveState(host.stderrLogs());
    moveState(host.lastConnectionError());
    moveState(host.approvalFailures());
    moveToolCount(serverName, updatedConfig.name);

    const reconnect = () => host.handleConnectionStateChange(updatedConfig.name, updatedConfig);
    // A rename changes nothing about what a running local app starts, so FLUJO itself starts it again
    // when the person renaming it may not.
    const startedByFlujo = wasRunning && updatedConfig.transport === 'stdio' && !(await mayStartHostProgram());
    if (startsAgain) await (startedByFlujo ? runWithoutAccountPrincipal(reconnect) : reconnect());
  } else if (host.getClient(updatedConfig.name) || needsStart(updates)) {
    await host.handleConnectionStateChange(updatedConfig.name, updatedConfig);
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

type SavedUpdate = { config: MCPServerConfig; updatedConfig: MCPServerConfig; isRename: boolean; effectiveRootsChanged: boolean };

/** Read the app list, apply this update and save it, all in one turn so no other save is lost. */
async function saveUpdate(
  host: ServerConfigUpdateHost,
  serverName: string,
  updates: Partial<MCPServerConfig>,
  options: UpdateServerConfigOptions,
  turn: ServerConfigTurn,
): Promise<SavedUpdate | MCPServiceResponse> {
  updates = withoutShownState(updates);
  delete updates.givenName;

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
  let config = configs.find((c) => c.name === serverName);
  const isNew = !config;
  if (options.createOnly && config) {
    return { success: false, error: `Server "${serverName}" already exists`, statusCode: 409 };
  }

  // A rename arrives as a PUT whose path is the CURRENT (old) name and whose body
  // carries a different `name`. Detect it up front: the storage swap below already
  // re-keys the entry, but the live connection and per-name state are still keyed by
  // the old name and must be migrated explicitly (see the connection handling at the
  // end of this method).
  if (config?.givenName && updates.name === config.givenName) updates.name = serverName;
  const isRename =
    !!config &&
    typeof updates.name === "string" &&
    updates.name !== serverName;

  if (isRename) Object.assign(updates, freeNames(updates.name!, configs.filter(c => c !== config)));

  if (!config && updates.name) {
    // New HTTP servers must not inherit the stdio launch surface.
    log.info(
      `updateServerConfig: Creating new server config for ${updates.name}`,
    );
    const remote = updates.transport === 'streamable' || updates.transport === 'sse';
    const created: MCPServerConfig = {
      name: updates.name,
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
    return { success: false, error: `Server ${serverName} not found` };
  }
  if (!config) return { success: false, error: `Server ${serverName} not found` };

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
  const saveResult = await saveConfig(
    new Map(configs.map((c) => [c.name, c])),
    turn,
  );
  if (!saveResult.success) {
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

  return { config, updatedConfig, isRename, effectiveRootsChanged };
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
    if (config.transport === 'stdio' && config.command?.trim() === '' && !('launch' in config)) return;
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
export async function removeServerConfig(host: ServerConfigUpdateHost, serverName: string): Promise<MCPServiceResponse> {
  log.debug(`deleteServerConfig: Entering method for server ${serverName}`);

  const removal = await withServerConfigTurn(async (turn) => {
    const configsResult = await host.loadServerConfigs();
    if (!Array.isArray(configsResult)) {
      log.warn(`deleteServerConfig: Failed to load configs:`, configsResult.error);
      return { saveResult: configsResult, close: undefined };
    }
    const configs = configsResult;
    const index = configs.findIndex((c) => c.name === serverName);
    if (index === -1) {
      log.warn(`deleteServerConfig: Server ${serverName} not found in configs`);
      return { saveResult: { success: false, error: `Server ${serverName} not found` }, close: undefined };
    }
    const [removed] = configs.splice(index, 1);
    log.debug(`deleteServerConfig: Saving updated configs after deleting ${serverName}`);
    await assertBundledFlujoWorkloadEffectCurrent();
    const close = retireServer(host, removed, async () => {
      const { releaseServerFiles } = await import('./serverDeletion');
      await releaseServerFiles(removed);
    });
    const saveResult = await saveConfig(new Map(configs.map((c) => [c.name, c])), turn);
    if (saveResult.success) await noteItemSave('app', { itemId: serverName, name: serverName, before: removed, after: null });
    return { saveResult, close };
  });
  const { saveResult, close } = removal;
  if (!close) return saveResult;

  if (saveResult.success) {
    log.info(`deleteServerConfig: Successfully deleted server ${serverName}`);
    unpinServer(serverName, ALWAYS_ON_PIN);
    await close();
  } else {
    forgetRetiringServer(serverName);
    log.warn(
      `deleteServerConfig: Error saving configs after deleting ${serverName}:`,
      saveResult.error,
    );
  }

  return saveResult;
}

/** Brings a deleted app back. An app that has its name by now keeps it; the old one then gets another. */
export async function restoreServerConfig(host: ServerConfigUpdateHost, deleted: MCPServerConfig): Promise<string> {
  const restored = await withServerConfigTurn(async (turn) => {
    const configs = await host.loadServerConfigs();
    if (!Array.isArray(configs)) throw new Error(configs.error);
    const { name, givenName = deleted.givenName } = freeNames(deleted.name, configs);
    const config = { ...deleted, name, ...(givenName ? { givenName } : {}) };
    const saved = await saveConfig(new Map([...configs, config].map((c) => [c.name, c])), turn);
    if (!saved.success) throw new Error(saved.error);
    await noteItemSave('app', { itemId: name, name, before: null, after: config });
    return config;
  });
  forgetRetiringServer(restored.name);
  if (restored.alwaysOn) pinServer(restored.name, ALWAYS_ON_PIN);
  await handleConnectionStateChange(host, restored.name, restored)
    .catch((error: unknown) => log.warn(`Brought ${restored.name} back, but could not start it yet`, error));
  return restored.name;
}
