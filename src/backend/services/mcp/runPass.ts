// An automation that works alone may call this very FLUJO over its web address. The call carries a pass, so that it is
// known as a part of that work and does not wait for it.
import { passOfThisWork, runWithPass } from '@/backend/execution/flow/runBarrier';
import { isBuiltInFlujoServer } from '@/backend/services/fleet/fleetCaller';
import { isOwnAddress } from '@/backend/services/fleet/localOrigin';
import type { MCPServerConfig } from '@/shared/types/mcp';

/** The pass for a tool call, when its server is this FLUJO. Nobody else gets it. */
export async function passForServer(loadConfig: () => Promise<MCPServerConfig | null>): Promise<string | undefined> {
  const pass = passOfThisWork();
  if (!pass) return undefined;
  const config = await loadConfig();
  const isThisFlujo = isBuiltInFlujoServer(config) || (config !== null && 'serverUrl' in config && isOwnAddress(config.serverUrl));
  return isThisFlujo ? pass : undefined;
}

/** Answers a tool call as the work its `_meta.flujo.runPass` belongs to. */
export function runWithPassOf<T>(meta: unknown, work: () => T): T {
  const { runPass } = (meta as { flujo?: { runPass?: unknown } } | undefined)?.flujo ?? {};
  return runWithPass(typeof runPass === 'string' ? runPass : undefined, work);
}
