import path from 'node:path';
import { identityDigest } from '@/backend/utils/identityDigest';
import { z } from 'zod';
import { DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/sdk/client/stdio.js';
import { DEFAULT_INHERITED_ENV_VARS as V2_INHERITED_ENV_VARS } from '@modelcontextprotocol/client/stdio';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { MCPServerConfig, MCPStdioConfig } from '@/shared/types/mcp';
import { getCurrentWorkspace, getWorkspaceDataDir, isValidWorkspaceName } from '@/utils/workspace';
import { ownerPolicySchema } from '../security/ownerCredentials';
import { readPrivateApprovalAsync, trustedHostMcpApprovalAsync, TrustedHostMcpError, type TrustedHostApproval } from '../security/trustedHostMcp';
import { getManagedTrustedHost } from './trustedHost';
import { isSameApp } from './connectionNames';
import type { AcquireResult } from './mcpLeasePool';
import { serverConfigInUse } from './retiringServers';
import { getLocalHostLaunch, localHostMcpAllowed } from './localHost';
import {
  createIsolatedMcpLaunch, isolatedMcpPolicyDigest, isolatedMcpPolicySchema, McpIsolationError,
  type IsolatedMcpLaunch,
} from '../security/isolatedMcp';

const approvalSchema = z.object({
  schemaVersion: z.literal(1),
  ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  approvals: z.array(z.object({
    workspace: z.string().refine(isValidWorkspaceName),
    serverName: z.string().min(1).max(256).refine(value => !/[\x00-\x1f\x7f]/.test(value)),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }).strict()).max(128),
}).strict().refine(value => new Set(value.approvals.map(item => JSON.stringify([item.workspace, item.serverName]))).size === value.approvals.length);

async function readPrivatePolicy(filename: string | undefined): Promise<unknown> {
  try { return await readPrivateApprovalAsync(filename); }
  catch { throw new McpIsolationError('ISOLATION_UNAVAILABLE'); }
}

export async function approvedIsolationDigest(config: MCPStdioConfig, workspace = getCurrentWorkspace()): Promise<string> {
  try {
    const policy = isolatedMcpPolicySchema.parse(config.isolation);
    if (JSON.stringify(policy.command) !== JSON.stringify([config.command, ...(config.args ?? [])])
        || config.enableMcpApps || config.enableMcpSkills || config.sampling?.enabled || config.elicitation?.enabled) {
      throw new McpIsolationError('ISOLATION_POLICY_INVALID');
    }
    const approvals = approvalSchema.parse(await readPrivatePolicy(process.env.FLUJO_MCP_ISOLATION_FILE));
    const owner = ownerPolicySchema.parse(await readPrivatePolicy(process.env.FLUJO_OWNER_AUTH_FILE));
    const approved = approvals.approvals.find(item => item.workspace === workspace && item.serverName === config.name);
    const digest = isolatedMcpPolicyDigest(policy);
    if (owner.ownerId !== approvals.ownerId || !approved || approved.expiresAt <= Date.now()
        || approved.policyDigest !== digest) throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
    return digest;
  } catch (error) {
    if (error instanceof McpIsolationError) throw error;
    throw new McpIsolationError('ISOLATION_UNAVAILABLE');
  }
}

/** A private isolation grant cannot be bypassed by omitting it from an imported config. */
export async function assertNoIsolationGrant(config: MCPStdioConfig): Promise<void> {
  if (localHostMcpAllowed(config) || process.env.FLUJO_MCP_ISOLATION_FILE === undefined) return;
  try {
    const approvals = approvalSchema.parse(await readPrivatePolicy(process.env.FLUJO_MCP_ISOLATION_FILE));
    if (approvals.approvals.some(item => item.workspace === getCurrentWorkspace() && item.serverName === config.name)) {
      throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
    }
  } catch (error) {
    if (error instanceof McpIsolationError) throw error;
    throw new McpIsolationError('ISOLATION_UNAVAILABLE');
  }
}

/**
 * A host launch needs the local host allowance, or no isolation grant and the owner's trusted-host
 * approval. Returns that approval, or undefined when the local host allowance admits the launch.
 */
export async function assertHostMcpLaunchAllowed(config: MCPStdioConfig): Promise<TrustedHostApproval | undefined> {
  if (localHostMcpAllowed(config)) return undefined;
  await assertNoIsolationGrant(config);
  return trustedHostMcpApprovalAsync(config);
}

export interface ManagedMcpIsolation {
  readonly launch: IsolatedMcpLaunch;
  readonly policyDigest: string;
  readonly workspace: string;
  readonly serverName: string;
  readonly cleanupPending: boolean;
  close(): ReturnType<IsolatedMcpLaunch['close']>;
}

declare global {
  var __flujo_mcp_isolated_generations: Map<string, ManagedMcpIsolation> | undefined;
  var __flujo_mcp_isolation_launches: Set<string> | undefined;
}

function registry(): Map<string, ManagedMcpIsolation> {
  return global.__flujo_mcp_isolated_generations ??= new Map();
}

/** Generations being created: a second launch of the same server meets them as active. */
function launching(): Set<string> {
  return global.__flujo_mcp_isolation_launches ??= new Set();
}

export async function prepareMcpIsolation(config: MCPStdioConfig, environment: Record<string, string>): Promise<ManagedMcpIsolation> {
  const workspace = getCurrentWorkspace();
  const policyDigest = await approvedIsolationDigest(config, workspace);
  const key = JSON.stringify([workspace, config.name]);
  const predecessor = registry().get(key);
  if (launching().has(key) || (predecessor && !predecessor.cleanupPending)) throw new McpIsolationError('ISOLATION_UNAVAILABLE');
  launching().add(key);
  try {
    // A predecessor still being removed is waited for; one whose removal stays
    // unobserved is tried again here, and the next launch tries once more.
    if (predecessor && (await predecessor.close()).outcome === 'unknown') throw new McpIsolationError('ISOLATION_UNAVAILABLE');
    const workspaceRoot = path.resolve(getWorkspaceDataDir());
    const ownershipKey = identityDigest(JSON.stringify([
      process.platform === 'win32' ? workspaceRoot.toLowerCase() : workspaceRoot, config.name,
    ]));
    const launch = await createIsolatedMcpLaunch(config.isolation, policyDigest, workspaceRoot, environment, { key: ownershipKey });
    let cleanupPending = false;
    const managed: ManagedMcpIsolation = Object.freeze({ launch, policyDigest, workspace, serverName: config.name,
      get cleanupPending() { return cleanupPending; },
      close: async () => {
        cleanupPending = true;
        const result = await launch.close();
        if (result.outcome !== 'unknown' && registry().get(key) === managed) registry().delete(key);
        return result;
      },
    });
    registry().set(key, managed);
    return managed;
  } finally { launching().delete(key); }
}

/**
 * Finish every container removal that started without a caller waiting for it
 * (a server that stopped by itself), and try again any that stayed unobserved.
 * The application's shutdown runs this before the process exits.
 */
export async function settleMcpIsolationCleanup(): Promise<void> {
  await Promise.allSettled([...registry().values()].filter(managed => managed.cleanupPending).map(managed => managed.close()));
}

/** Starts the authority retirement and the container removal together; neither can skip the other. */
async function retireIsolated(managed: ManagedMcpIsolation, onRetire?: () => Promise<void> | void): Promise<void> {
  const [retirement] = await Promise.allSettled([new Promise<void>(resolve => { resolve(onRetire?.()); }), managed.close()]);
  if (retirement.status === 'rejected') throw retirement.reason;
}

/** Override SDK defaults as well as explicit values; the CLI needs no account home/PATH. */
export function isolatedSdkEnvironment(launch: IsolatedMcpLaunch): Record<string, string> {
  const inheritedNames = new Set([...DEFAULT_INHERITED_ENV_VARS, ...V2_INHERITED_ENV_VARS]);
  const env = Object.fromEntries([...inheritedNames].map(name => [name, '']));
  Object.assign(env, launch.env);
  if (process.platform === 'win32') env.SYSTEMROOT = launch.env.SystemRoot || 'C:\\Windows';
  return env;
}

interface IsolationTransport {
  __flujoMcpIsolation?: ManagedMcpIsolation;
  __flujoInnerTransport?: unknown;
  start(): Promise<void>;
  close(): Promise<void>;
  onclose?: () => void;
}

export function getManagedMcpIsolation(transport: unknown): ManagedMcpIsolation | undefined {
  const seen = new Set<unknown>();
  let current = transport;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const candidate = current as IsolationTransport;
    if (candidate.__flujoMcpIsolation) return candidate.__flujoMcpIsolation;
    current = candidate.__flujoInnerTransport;
  }
  return undefined;
}

export function attachMcpIsolation(transport: IsolationTransport, config: MCPStdioConfig, managed: ManagedMcpIsolation, onRetire?: () => Promise<void> | void): void {
  transport.__flujoMcpIsolation = managed;
  const start = transport.start.bind(transport);
  const close = transport.close.bind(transport);
  // The SDK reports a closed transport synchronously. Retirement runs on; a
  // failure stays recorded for the next launch, which waits for it and retries.
  const wrapClose = (callback: (() => void) | undefined) => () => {
    void retireIsolated(managed, onRetire).catch(() => undefined);
    callback?.();
  };
  let onclose = wrapClose(transport.onclose);
  Object.defineProperty(transport, 'onclose', { configurable: true,
    get: () => onclose,
    set: (callback: (() => void) | undefined) => { onclose = wrapClose(callback); },
  });
  transport.start = async () => {
    try {
      if (getCurrentWorkspace() !== managed.workspace || await approvedIsolationDigest(config, managed.workspace) !== managed.policyDigest) {
        throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
      }
      await start();
    } catch (error) { await retireIsolated(managed, onRetire); throw error; }
  };
  transport.close = async () => {
    // Remove the server before closing the attach client. An attach client's
    // exit is not a container exit witness, and a hanging SDK close cannot skip it.
    const retirement = retireIsolated(managed, onRetire);
    await retirement.catch(() => undefined);
    await close();
    await retirement;
  };
}

/** Re-read policy/config at final tool dispatch; never treat stored approval as authority. */
async function currentServerConfig(serverName: string): Promise<MCPServerConfig | undefined> {
  const configs = await (await import('./config')).loadServerConfigs(serverName);
  if (!Array.isArray(configs)) throw new McpIsolationError('ISOLATION_UNAVAILABLE');
  return serverConfigInUse(configs, serverName);
}

function hasStdioTransport(transport: unknown): boolean {
  const seen = new Set<object>();
  let current = transport;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { __flujoKind?: unknown; __flujoStdioKey?: unknown;
      __flujoInnerTransport?: unknown; constructor?: { name?: string } };
    if (candidate.__flujoKind === 'stdio' || candidate.__flujoStdioKey !== undefined
      || candidate.constructor?.name === 'StdioClientTransport') return true;
    current = candidate.__flujoInnerTransport;
  }
  return false;
}

/** Protected Source servers have no public catalog row. Re-read their current
 * private config, resolve credential headers independently, and bind dispatch
 * to the identity token stamped on the connected client. The optional caller
 * config is deliberately not an authority here. */
async function assertProtectedStreamableDispatch(client: Client, serverName: string): Promise<boolean> {
  const extensions = await import('@/backend/execution/extensions');
  if (!extensions.isProtectedExecutionServer(serverName)) return false;
  let config: MCPServerConfig | undefined;
  try { config = extensions.executionProtectedServerConfig(serverName); }
  catch {
    try { await client.close(); } catch { /* retain transport cleanup uncertainty */ }
    throw new McpIsolationError('ISOLATION_UNAVAILABLE');
  }
  // Some protected adapters validate an ordinary catalog config without
  // supplying a private overlay. Keep their existing catalog path intact.
  if (!config) return false;
  try {
    if (!client.transport || getLocalHostLaunch(client.transport) || getManagedTrustedHost(client.transport)
      || getManagedMcpIsolation(client.transport) || hasStdioTransport(client.transport)) {
      throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
    }
    if (config.name !== serverName || config.disabled || config.transport !== 'streamable') {
      throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
    }
    extensions.assertExecutionServerConfig(config);
    const connection = await import('./connection');
    const current = await connection.resolveConfigHeaders(config);
    extensions.assertExecutionServerConfig(current);
    const fingerprint = connection.clientProtectedConfigFingerprint(client);
    if (current.name !== serverName || current.disabled || current.transport !== 'streamable'
      || !fingerprint || fingerprint !== connection.protectedConfigFingerprint(current)) {
      throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
    }
    return true;
  } catch (error) {
    try { await client.close(); } catch { /* retain transport cleanup uncertainty */ }
    if (error instanceof McpIsolationError) throw error;
    throw new McpIsolationError('ISOLATION_UNAVAILABLE');
  }
}

/** Whether a local app still runs with the settings it has now. */
async function startedWithSavedSettings(client: Client, serverName: string): Promise<boolean> {
  const launch = getLocalHostLaunch(client.transport);
  const saved = launch && await currentServerConfig(serverName);
  return !launch || !saved || launch.startedWith(saved).catch(() => false);
}

/**
 * A local app that got other settings starts with them before it gets the call. A call that has its lease by then ends
 * with the app as it was: its connection stays open beside the new one until the lease is given back.
 */
export async function leaseWithSavedSettings<T extends AcquireResult>(
  serverName: string, acquire: () => Promise<T>, startAgain: () => Promise<unknown>,
): Promise<T> {
  const acquired = await acquire();
  if (!acquired.lease || await startedWithSavedSettings(acquired.lease.client, serverName)) return acquired;
  acquired.lease.release();
  await startAgain();
  return acquire();
}

export async function assertMcpIsolationDispatch(client: Client, serverName: string, config?: MCPServerConfig | null): Promise<void> {
  if (await assertProtectedStreamableDispatch(client, serverName)) return;
  const localLaunch = getLocalHostLaunch(client.transport);
  if (localLaunch) {
    try {
      const stored = await currentServerConfig(serverName);
      if (!stored || !isSameApp(stored.name, serverName)) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
      localLaunch.assertAllowed(stored);
    } catch (error) {
      try { await client.close(); } catch { /* lifecycle receipts retain unknown cleanup */ }
      throw error;
    }
    return;
  }
  const host = getManagedTrustedHost(client.transport);
  if (host) {
    try {
      // Always read the authoritative stored configuration. A caller snapshot,
      // new same-name grant, or missing policy environment cannot reuse a client.
      const current = await currentServerConfig(serverName);
      if (!current || current.disabled || current.transport !== 'stdio' || serverName !== host.serverName) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
      await host.assertCurrent(current);
    } catch (error) {
      await host.retire();
      try { await client.close(); } catch { /* lifecycle receipts retain unknown cleanup */ }
      if (error instanceof TrustedHostMcpError) throw error;
      throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
    }
    return;
  }
  const managed = getManagedMcpIsolation(client.transport);
  if (!managed) {
    try {
      const current = await currentServerConfig(serverName);
      if (!current || current.disabled) throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
      if (current?.isolation !== undefined) throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
      const seen = new Set<object>();
      let transport: unknown = client.transport;
      let local = current.transport === 'stdio' || config?.transport === 'stdio';
      while (transport && typeof transport === 'object' && !seen.has(transport)) {
        seen.add(transport);
        const candidate = transport as { __flujoKind?: unknown; __flujoStdioKey?: unknown;
          __flujoInnerTransport?: unknown; constructor?: { name?: string } };
        local ||= candidate.__flujoKind === 'stdio' || candidate.__flujoStdioKey !== undefined
          || candidate.constructor?.name === 'StdioClientTransport';
        transport = candidate.__flujoInnerTransport;
      }
      if (local) {
        // A newly approved same-name config cannot retrospectively authorize
        // the unknown command/revision of an older untracked host process.
        throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
      }
    } catch (error) {
      try { await client.close(); } catch { /* retain cleanup uncertainty */ }
      if (error instanceof TrustedHostMcpError) {
        throw error;
      }
      if (error instanceof McpIsolationError) throw error;
      throw new McpIsolationError('ISOLATION_UNAVAILABLE');
    }
    return;
  }
  try {
    const current = await currentServerConfig(serverName);
    if (!current || current.disabled || current.transport !== 'stdio' || current.isolation === undefined
        || getCurrentWorkspace() !== managed.workspace || serverName !== managed.serverName
        || await approvedIsolationDigest(current, managed.workspace) !== managed.policyDigest) {
      throw new McpIsolationError('ISOLATION_RECONSENT_REQUIRED');
    }
  } catch (error) {
    await managed.close();
    if (error instanceof McpIsolationError) throw error;
    throw new McpIsolationError('ISOLATION_UNAVAILABLE');
  }
}
