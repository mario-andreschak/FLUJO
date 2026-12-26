import { liveRunState } from '@/backend/execution/flow/handlers/reportProblemTool';
import { askingChatOf } from '@/backend/execution/flow/pendingInputs';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { createLogger } from '@/utils/logger';
import { runOfOwnerScope } from './ownerScope';

const log = createLogger('backend/services/mcp/installedByItself');

interface Installed { installed: boolean; alreadyExisted?: boolean; serverName?: string }

/**
 * An AI installed an app without the person: the page of the app says so from now on. `run` is the run whose AI did it.
 * An app that was there before stays the person's own.
 */
export async function noteInstalledByItself({ installed, alreadyExisted, serverName }: Installed, why: unknown, run?: string): Promise<void> {
  if (!installed || alreadyExisted || !serverName) return;
  const asking = runOfOwnerScope(run);
  const state = asking && liveRunState(asking);
  try {
    const flow = state?.flowId ? await flowService.getFlow(state.flowId) : undefined;
    await mcpService.updateServerConfig(serverName, { installedByItself: {
      at: new Date().toISOString(),
      agent: flow?.name,
      chat: askingChatOf(state),
      why: typeof why === 'string' && why.trim() ? why.trim() : undefined,
    } });
  } catch (error) {
    log.warn(`Could not note on "${serverName}" that FLUJO installed it by itself`, error);
  }
}
