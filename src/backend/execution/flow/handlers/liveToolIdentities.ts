import { hasResumedLinkedAppCall } from '@/backend/services/fleet/callAppThere';
import { serverRelayOf } from '@/backend/services/fleet/relayPaths';
import { mcpService } from '@/backend/services/mcp';
import { currentServerName } from '@/backend/services/mcp/appNames';
import { serverConfigInUse } from '@/backend/services/mcp/retiringServers';
import { untilAppIsReady } from '@/backend/services/mcp/untilAppIsReady';
import { isBackSoon } from './isBackSoon';
import { liveRunState } from './reportProblemTool';
import { createSessionToolIdentities, type AppsOfNow, type DecodedTool, type SessionToolIdentities } from './toolNamespace';

/** The work that calls: a chat says that it waits for an app, and Stop ends the wait. */
export interface CallingWork { conversationId?: string; signal?: AbortSignal }

export async function resumedLinkedAppServer(
  offeredServer: string,
  toolName: string,
  context: { toolCallId?: string; conversationId?: string; runId?: string },
): Promise<string | undefined> {
  if (!context.toolCallId || (!context.conversationId && !context.runId)) return undefined;
  const state = liveRunState({ runId: context.runId, conversationId: context.conversationId });
  if (!state?.linkedCalls?.[context.toolCallId]?.id) return undefined;
  const server = await currentServerName(offeredServer);
  const configs = await mcpService.loadServerConfigs();
  const config = Array.isArray(configs) ? serverConfigInUse(configs, server) : undefined;
  const relay = config && 'serverUrl' in config ? serverRelayOf(config.serverUrl) : null;
  return relay && hasResumedLinkedAppCall(relay, context.conversationId, toolName, context) ? server : undefined;
}

export const appsOfNow = (work: CallingWork): AppsOfNow => ({
  async ready(server) {
    const name = await currentServerName(server);
    const saved = async () => {
      const configs = await mcpService.loadServerConfigs();
      return Array.isArray(configs) ? serverConfigInUse(configs, name) ?? null : null;
    };
    if (!await untilAppIsReady(saved, work)) work.signal?.throwIfAborted();
    return name;
  },
  async tools(server) {
    let { success, error } = await mcpService.connectServer(server);
    if (!success && await isBackSoon(server, work)) ({ success, error } = await mcpService.connectServer(server));
    return success ? mcpService.listServerTools(server, 'model') : { tools: [], error: error ?? 'it does not start' };
  },
});

/** The tools of a session that keeps them for a whole turn or run. A protected execution never changes its connection. */
export function liveSessionToolIdentities(
  toolNameMap: Readonly<Record<string, DecodedTool>> | undefined,
  work: CallingWork | 'protected',
): SessionToolIdentities {
  return createSessionToolIdentities(toolNameMap, mcpService, work === 'protected' ? undefined : appsOfNow(work));
}
