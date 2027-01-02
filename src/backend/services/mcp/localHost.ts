import type { MCPServerConfig, MCPStdioConfig } from '@/shared/types/mcp';
import { getCurrentWorkspace } from '@/utils/workspace';
import { TrustedHostMcpError } from '../security/trustedHostMcp';
import { isSameApp } from './connectionNames';
import { launchForm } from './launchForm';

/**
 * Whether an app may start with what its settings say, because this FLUJO uses no private approvals.
 * How FLUJO is reached is not part of it: who may start programs here is decided by `hostAccess.ts`.
 */
export function localHostMcpAllowed(config: MCPServerConfig): boolean {
  return config.transport === 'stdio' && !config.disabled
    && config.isolation === undefined && config.trustedHost === undefined
    && process.env.FLUJO_OWNER_AUTH_FILE === undefined
    && process.env.FLUJO_MCP_TRUSTED_HOST_FILE === undefined
    && process.env.FLUJO_MCP_ISOLATION_FILE === undefined
    && process.env.FLUJO_WORKER_MODE !== '1';
}

interface LocalHostTransport {
  start(): Promise<void>;
  __flujoInnerTransport?: object;
}

interface LocalHostLaunch {
  /** Refuses a call when the app is another one now, or may no longer run without an approval. */
  assertAllowed(config: MCPServerConfig): void;
  /** Accepts the stored or the launch form; both are compared in launch form. */
  startedWith(config: MCPServerConfig): Promise<boolean>;
}

// Bind dispatch to a transport created by our factory, never to an arbitrary
// untracked child or a newly approved same-name server.
const registry = globalThis as typeof globalThis & {
  __flujoLocalHostMcpLaunches?: WeakMap<object, LocalHostLaunch>;
};
const launches = registry.__flujoLocalHostMcpLaunches ??= new WeakMap<object, LocalHostLaunch>();

export function getLocalHostLaunch(transport: unknown): LocalHostLaunch | undefined {
  const seen = new Set<object>();
  while (transport && typeof transport === 'object' && !seen.has(transport)) {
    seen.add(transport);
    const launch = launches.get(transport);
    if (launch) return launch;
    transport = (transport as LocalHostTransport).__flujoInnerTransport;
  }
  return undefined;
}

/** `config` is the launch form the transport starts with. */
export function attachLocalHostLaunch(transport: LocalHostTransport, config: MCPStdioConfig,
  options: { isolateRuntimeHome: boolean }): void {
  const captured = structuredClone(config);
  const workspace = getCurrentWorkspace();
  const isAllowed = (current: MCPServerConfig): current is MCPStdioConfig =>
    localHostMcpAllowed(current) && getCurrentWorkspace() === workspace && isSameApp(current.name, captured.name);
  const assertAllowed = (current: MCPServerConfig) => {
    if (!isAllowed(current)) throw new TrustedHostMcpError('HOST_CONSENT_REQUIRED');
  };
  assertAllowed(captured);
  launches.set(transport, {
    assertAllowed,
    async startedWith(given) {
      const [{ localLaunchFingerprint }, current] = await Promise.all([import('./connection'), launchForm(given)]);
      return isAllowed(current)
        && localLaunchFingerprint(current, options.isolateRuntimeHome) === localLaunchFingerprint(captured, options.isolateRuntimeHome);
    },
  });
  const start = transport.start.bind(transport);
  transport.start = async () => {
    assertAllowed(captured);
    await start();
    assertAllowed(captured);
  };
}
