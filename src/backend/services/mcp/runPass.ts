// An automation that works alone may call this very FLUJO over its web address. The call carries a pass, so that it is
// known as a part of that work and does not wait for it.
import { passOfThisWork, runWithPass } from '@/backend/execution/flow/runBarrier';
import { isBuiltInFlujoServer } from '@/backend/services/fleet/fleetCaller';
import { isOwnAddress } from '@/backend/services/fleet/localOrigin';
import { foldersForToolCall } from './roots';
import type { MCPServerConfig } from '@/shared/types/mcp';

/** The pass for a tool call, when its server is this FLUJO. Nobody else gets it. */
async function passForServer(loadConfig: () => Promise<MCPServerConfig | null>): Promise<string | undefined> {
  const pass = passOfThisWork();
  if (!pass) return undefined;
  const config = await loadConfig();
  const isThisFlujo = isBuiltInFlujoServer(config) || (config !== null && 'serverUrl' in config && isOwnAddress(config.serverUrl));
  return isThisFlujo ? pass : undefined;
}

/** What a tool call brings to its server: the folders of its chat, and the pass of the work it is a part of. */
export async function carriedByToolCall(loadConfig: () => Promise<MCPServerConfig | null>, conversationId: string | undefined) {
  const config = () => loadConfig().catch(() => null);
  const runPass = await passForServer(config);
  const folders = conversationId ? await foldersForToolCall(await config(), conversationId) : {};
  return { ...folders, runPass };
}

/** Answers a tool call as the work its `_meta.flujo.runPass` belongs to. */
export function runWithPassOf<T>(meta: unknown, work: () => T): T {
  const { runPass } = (meta as { flujo?: { runPass?: unknown } } | undefined)?.flujo ?? {};
  return runWithPass(typeof runPass === 'string' ? runPass : undefined, work);
}
