import { randomUUID } from 'node:crypto';
import { mcpAppRuntimeBrokerEnabled } from '@/shared/utils/mcpClientFeatures';
import { DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/sdk/client/stdio.js';
import { DEFAULT_INHERITED_ENV_VARS as BETA_INHERITED_ENV_VARS } from '@modelcontextprotocol/client/stdio';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { getCurrentWorkspace } from '@/utils/workspace';
import { TrustedHostMcpError, trustedHostEnvironment, trustedHostMcpApprovalAsync, trustedHostMcpPolicySchema, sameTrustedHostConsent, verifyTrustedHostMcp, trustedHostPackageRunnerContext } from '../security/trustedHostMcp';
import { mcpStringDataRecord } from '@/utils/mcp/connectionData';
import { assertPackageRunnerResolution, packageRunnerArguments } from '../security/protectedPackageRunner';
import { GOAL_ENDURANCE_FIXTURE_TOKEN_ENV, resolveGoalEnduranceFixtureToken } from './goalEnduranceFixtureEnvironment';
import { activatePendingWorkload, activeWorkloadExpiresAt, getPendingWorkloadEnvironment, revokePendingWorkload, type PendingBundledFlujoWorkload } from '../security/bundledFlujoWorkload';
import { resolveRuntimeHomeIsolation } from './runtimeHomeIsolation';
import { stdioLaunchForm } from './launchForm';

const BROKER_NAMES = ['FLUJO_MCP_APP_RUNTIME_REGISTER_URL', 'FLUJO_MCP_APP_RUNTIME_REGISTER_TOKEN'];
const RESERVED_RUNTIME_NAMES = [...BROKER_NAMES, GOAL_ENDURANCE_FIXTURE_TOKEN_ENV, 'FLUJO_SNAPSHOT_CONTROL_TOKEN', 'FLUJO_WORKER_MODE', 'FLUJO_MCP_WORKLOAD_TOKEN', 'FLUJO_MCP_WORKLOAD_AUDIENCE'];
// MCP clients are shared across Next's route/instrumentation module graphs.
// Their captured launch identity must follow the same process-wide lifetime.
// This stores the original guard, never a cached approval verdict: every use
// still rechecks the private grant, configuration and source through that guard.
const managedHostsKey = Symbol.for('FLUJO:managed-trusted-host-transports:v1');
const managedHosts = (() => {
  const existing = Object.getOwnPropertyDescriptor(globalThis, managedHostsKey);
  if (existing) {
    if (!('value' in existing) || existing.configurable || existing.writable || !(existing.value instanceof WeakMap)) {
      throw new Error('Trusted host transport registry refused.');
    }
    return existing.value as WeakMap<object, ManagedTrustedHost>;
  }
  const hosts = new WeakMap<object, ManagedTrustedHost>();
  Object.defineProperty(globalThis, managedHostsKey, { value: hosts, writable: false, configurable: false, enumerable: false });
  return hosts;
})();
// The active bundled FLUJO launch of each workspace's server, shared by every
// server graph like the registry above. It only says when that launch's access
// ends; every request still runs the full durable check.
const launchedWorkloadsKey = Symbol.for('FLUJO:bundled-workload-launches:v1');
const launchedWorkloads: Map<string, PendingBundledFlujoWorkload> = (globalThis as Record<symbol, unknown>)[launchedWorkloadsKey] as Map<string, PendingBundledFlujoWorkload> | undefined
  ?? ((globalThis as Record<symbol, unknown>)[launchedWorkloadsKey] = new Map<string, PendingBundledFlujoWorkload>()) as Map<string, PendingBundledFlujoWorkload>;
const launchKey = (workspace: string, serverName: string) => `${workspace}\u0000${serverName}`;

/**
 * True when the bundled FLUJO server's current launch has less than `withinMs`
 * of access left. That access is never extended, so a caller that is about to
 * use the server should start it again first.
 */
export function bundledWorkloadEndsWithin(serverName: string, withinMs: number, now = Date.now()): boolean {
  const expiresAt = activeWorkloadExpiresAt(launchedWorkloads.get(launchKey(getCurrentWorkspace(), serverName)));
  return expiresAt !== undefined && expiresAt - now < withinMs;
}
interface VerifiedWorkloadStart { config: MCPStdioConfig; generation: string; ownerId: string; digest: string; assertLive(): void }
const workloadStartProofs = new WeakMap<object, { capsule: PendingBundledFlujoWorkload; verified: VerifiedWorkloadStart }>();
export function assertVerifiedBundledFlujoWorkloadStart(proof: unknown, capsule: PendingBundledFlujoWorkload): VerifiedWorkloadStart {
  const selected = proof && typeof proof === 'object' ? workloadStartProofs.get(proof) : undefined;
  if (!selected || selected.capsule !== capsule) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
  selected.verified.assertLive();
  return selected.verified;
}

function workerRuntimeCredentials(config: MCPStdioConfig): Record<string, string> {
  const policy = trustedHostMcpPolicySchema.parse(config.trustedHost);
  if (process.env.FLUJO_WORKER_MODE !== '1' || policy.bundledInstallation?.packageDirectory !== 'flujo') return {};
  const environment = trustedHostEnvironment(config);
  const configured = new URL(environment.get('FLUJO_BASE_URL') || 'http://127.0.0.1:4200');
  const audience = new URL(process.env.FLUJO_BASE_URL || 'http://127.0.0.1:4200');
  if (!['http:', 'https:'].includes(configured.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(configured.hostname)
      || configured.username || configured.password || configured.href !== audience.href
      || environment.get('FLUJO_WORKSPACE') !== getCurrentWorkspace()
      || !policy.environmentNames.includes('FLUJO_WORKER_MODE') || !policy.environmentNames.includes('FLUJO_SNAPSHOT_CONTROL_TOKEN')
      || !process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN?.trim()) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
  return { FLUJO_WORKER_MODE: '1', FLUJO_SNAPSHOT_CONTROL_TOKEN: process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN };
}

interface HostTransport {
  start(): Promise<void>;
  close(): Promise<void>;
  onclose?: () => void;
  __flujoInnerTransport?: unknown;
}

export interface ManagedTrustedHost {
  readonly workspace: string;
  readonly serverName: string;
  readonly generation: string;
  /** Accepts the stored or the launch form; both are compared in launch form. */
  assertCurrent(config: MCPStdioConfig): Promise<void>;
  /** Refuses the generation at once; settles when its authority is durably retired. */
  retire(): Promise<void>;
}

/** Fixed absolute launch parameters bypass legacy runner/wrapper transformations. */
export async function resolveTrustedHostLaunch(config: MCPStdioConfig) {
  return (await resolveTrustedHostLaunchWithAuthority(config)).launch;
}

/** The launch parameters together with the owner approval they were checked against, read once. */
export async function resolveTrustedHostLaunchWithAuthority(config: MCPStdioConfig) {
  const authority = await trustedHostMcpApprovalAsync(config);
  const environment = new Map<string, string>();
  const names = new Set<string>();
  // Override the defaults of BOTH SDK generations, including inherited loaders.
  for (const name of [...DEFAULT_INHERITED_ENV_VARS, ...BETA_INHERITED_ENV_VARS,
    'NODE_OPTIONS', 'NODE_PATH', 'PYTHONPATH', 'PYTHONHOME', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH']) environment.set(name, '');
  for (const [name, value] of trustedHostEnvironment(config)) {
    const key = name.toUpperCase();
    if (names.has(key) || RESERVED_RUNTIME_NAMES.includes(key)) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
    names.add(key);
    if (!authority.policy.environmentNames.includes(name)) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
    if (process.platform === 'win32') {
      for (const existing of environment.keys()) if (existing.toUpperCase() === key) environment.delete(existing);
    }
    environment.set(name, value);
  }
  if (process.platform === 'win32' && !names.has('SYSTEMROOT')) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
  const fixtureToken = resolveGoalEnduranceFixtureToken(config);
  if (fixtureToken) {
    if (!authority.policy.environmentNames.includes(GOAL_ENDURANCE_FIXTURE_TOKEN_ENV)) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
    environment.set(GOAL_ENDURANCE_FIXTURE_TOKEN_ENV, fixtureToken);
  }
  for (const [name, value] of Object.entries(workerRuntimeCredentials(config))) environment.set(name, value);
  if (authority.policy.packageRunner) {
    const runner = authority.policy.packageRunner;
    try { await assertPackageRunnerResolution(authority.policy.sourceRoot, authority.policy.entryPoint, config.cwd!, runner,
      { ...trustedHostPackageRunnerContext(config), inspectClosure: false }); }
    catch { throw new TrustedHostMcpError('HOST_SOURCE_CHANGED'); }
    const cache = [...environment].find(([name]) => name.toUpperCase() === 'NPM_CONFIG_CACHE')?.[1];
    if (!cache) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
    return { authority, launch: { command: config.command,
      args: packageRunnerArguments(authority.policy.sourceRoot, runner, authority.policy.entryPoint, config.args ?? [], cache),
      cwd: config.cwd!, env: mcpStringDataRecord(environment) } };
  }
  return { authority, launch: { command: config.command, args: [...(config.args ?? [])], cwd: config.cwd!, env: mcpStringDataRecord(environment) } };
}

/** Only runner-issued scoped broker values can supplement the declared environment. */
export async function trustedHostBrokerEnvironment(config: MCPStdioConfig, broker: Record<string, string> | undefined): Promise<Record<string, string>> {
  if (!broker) return {};
  const { policy } = await trustedHostMcpApprovalAsync(config);
  if (!mcpAppRuntimeBrokerEnabled(config) || Object.keys(broker).some(name => !BROKER_NAMES.includes(name) || !policy.environmentNames.includes(name))) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
  return { ...broker };
}

export function getManagedTrustedHost(transport: unknown): ManagedTrustedHost | undefined {
  const seen = new Set<object>();
  let current = transport;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const managed = managedHosts.get(current);
    if (managed) return managed;
    current = (current as HostTransport).__flujoInnerTransport;
  }
  return undefined;
}

async function currentConfig(serverName: string): Promise<MCPStdioConfig> {
  const configs = await (await import('./config')).loadServerConfigs();
  const config = Array.isArray(configs) ? configs.find(item => item.name === serverName) : undefined;
  if (!config || config.disabled || config.transport !== 'stdio') throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
  return stdioLaunchForm(config);
}

/** Capture the launched identity, not whatever later happens to be approved. */
export async function attachTrustedHost(transport: HostTransport, config: MCPStdioConfig, onRetire?: () => Promise<void> | void, workload?: PendingBundledFlujoWorkload): Promise<void> {
  const captured = structuredClone(config);
  const initial = await trustedHostMcpApprovalAsync(captured);
  const fixtureToken = resolveGoalEnduranceFixtureToken(captured);
  const workerCredentials = workerRuntimeCredentials(captured);
  if (process.env.FLUJO_WORKER_MODE !== '1' && initial.policy.bundledInstallation?.packageDirectory === 'flujo' && !workload) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
  const workloadEnvironment = getPendingWorkloadEnvironment(captured, workload);
  const cancellation = new AbortController();
  let retired = false;
  const attachedAt = performance.now();
  type LaunchPhase = 'attached' | 'pre-start' | 'workload-activation' | 'transport-start' | 'post-start' | 'ready';
  let launchPhase: LaunchPhase = 'attached';
  // The generation is refused before the first await; the durable retirement
  // of its authority settles afterwards, in the order it was requested.
  const retireWithReason = async (reason: 'explicit' | 'close' | 'onclose' | 'start-failed') => {
    const steps: Promise<void>[] = [revokePendingWorkload(workload)];
    const key = launchKey(initial.workspace, captured.name);
    if (workload && launchedWorkloads.get(key) === workload) launchedWorkloads.delete(key);
    if (!retired) {
      retired = true; cancellation.abort();
      try {
        if (process.env.FLUJO_MCP_WORKLOAD_TRACE === '1') console.info('[trusted-host-retirement]', reason,
          launchPhase, Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - attachedAt))));
      } catch { /* Observation cannot replace retirement or cleanup. */ }
      steps.push(new Promise<void>(resolve => { resolve(onRetire?.()); }));
    }
    const errors = (await Promise.allSettled(steps)).flatMap(step => step.status === 'rejected' ? [step.reason] : []);
    if (errors.length) throw new AggregateError(errors, 'Trusted host retirement failed.');
  };
  const start = transport.start.bind(transport);
  const close = transport.close.bind(transport);
  const checkLive = () => {
    if (retired || getCurrentWorkspace() !== initial.workspace) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
    if (resolveGoalEnduranceFixtureToken(captured) !== fixtureToken) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
    if (JSON.stringify(workerRuntimeCredentials(captured)) !== JSON.stringify(workerCredentials)) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
    if (JSON.stringify(getPendingWorkloadEnvironment(captured, workload)) !== JSON.stringify(workloadEnvironment)) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
  };
  const managed: ManagedTrustedHost = Object.freeze({
    workspace: initial.workspace, serverName: config.name, generation: randomUUID(),
    retire: () => retireWithReason('explicit'),
    assertCurrent: async (given: MCPStdioConfig) => {
      checkLive();
      const current = await stdioLaunchForm(given);
      if (initial.policy.packageRunner) {
        if (await resolveRuntimeHomeIsolation(current) !== (initial.policy.runtimeHome === 'isolated')) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
      }
      if (current.name !== captured.name || current.disabled || !sameTrustedHostConsent(current, captured)) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
      const authority = await verifyTrustedHostMcp(current, cancellation.signal);
      // Fingerprinting yields. A snapshot from before that await cannot admit
      // a server that was removed, disabled or retargeted while checking bytes.
      const latest = await currentConfig(captured.name);
      const fresh = await trustedHostMcpApprovalAsync(latest, cancellation.signal);
      const final = await currentConfig(captured.name);
      if (initial.policy.packageRunner && await resolveRuntimeHomeIsolation(final) !== (initial.policy.runtimeHome === 'isolated')) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
      checkLive();
      if (authority.ownerId !== initial.ownerId || authority.digest !== initial.digest
          || fresh.ownerId !== initial.ownerId || fresh.digest !== initial.digest
          || !sameTrustedHostConsent(final, captured)) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
    },
  });
  managedHosts.set(transport, managed);
  // The SDK reports a closed transport synchronously. Retirement runs on; a
  // failure stays recorded for the next launch, which waits for it and retries.
  const wrapClose = (callback: (() => void) | undefined) => () => {
    void retireWithReason('onclose').catch(() => undefined);
    try { callback?.(); } catch (error) { throw new AggregateError([error], 'Trusted host close callback failed.'); }
  };
  let onclose = wrapClose(transport.onclose);
  Object.defineProperty(transport, 'onclose', {
    configurable: true,
    get: () => onclose,
    set: (callback: (() => void) | undefined) => { onclose = wrapClose(callback); },
  });
  transport.close = async () => {
    const errors: unknown[] = [];
    try { await retireWithReason('close'); } catch (error) { errors.push(error); }
    try { await close(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Trusted host close failed.');
  };
  transport.start = async () => {
    try {
      launchPhase = 'pre-start';
      // Runtime consent performs no package preparation or installer execution.
      await managed.assertCurrent(await currentConfig(captured.name));
      const fresh = await currentConfig(captured.name);
      const authority = await trustedHostMcpApprovalAsync(fresh, cancellation.signal);
      const final = await currentConfig(captured.name);
      checkLive();
      if (authority.ownerId !== initial.ownerId || authority.digest !== initial.digest
          || !sameTrustedHostConsent(final, captured)) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
      if (workload) {
        launchPhase = 'workload-activation';
        const proof = Object.freeze({});
        workloadStartProofs.set(proof, { capsule: workload, verified: Object.freeze({ config: captured,
          generation: managed.generation, ownerId: initial.ownerId, digest: initial.digest, assertLive: checkLive }) });
        try { await activatePendingWorkload(workload, proof); } finally { workloadStartProofs.delete(proof); }
        launchedWorkloads.set(launchKey(initial.workspace, captured.name), workload);
        await managed.assertCurrent(await currentConfig(captured.name));
        checkLive();
      }
      launchPhase = 'transport-start';
      if (initial.policy.packageRunner) {
        const finalConfig = await currentConfig(captured.name);
        if (!sameTrustedHostConsent(finalConfig, captured)
            || await resolveRuntimeHomeIsolation(finalConfig) !== (initial.policy.runtimeHome === 'isolated')) throw new TrustedHostMcpError('HOST_POLICY_INVALID');
        checkLive();
        try { await assertPackageRunnerResolution(initial.policy.sourceRoot, initial.policy.entryPoint, captured.cwd!, initial.policy.packageRunner,
          { ...trustedHostPackageRunnerContext(captured), inspectClosure: false }); }
        catch { throw new TrustedHostMcpError('HOST_SOURCE_CHANGED'); }
      }
      await start();
      // A revocation while the SDK awaited process startup closes this generation.
      launchPhase = 'post-start';
      await managed.assertCurrent(await currentConfig(captured.name));
      launchPhase = 'ready';
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      try { await retireWithReason('start-failed'); } catch (cleanup) { cleanupErrors.push(cleanup); }
      try { await close(); } catch (cleanup) { cleanupErrors.push(cleanup); }
      if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], 'Trusted host start and cleanup failed.', { cause: error });
      if (error instanceof TrustedHostMcpError) throw error;
      throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
    }
  };
}
