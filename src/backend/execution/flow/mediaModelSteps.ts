import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Model } from '@/shared/types/model';
import { HANDOFF_TOOL_PREFIX, SUBFLOW_TOOL_PREFIX } from '@/shared/utils/handoffNaming';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import { resolveOpenRouterMediaRoute } from '@/backend/services/model/adapters/openrouterMediaRouting';
import { isCallerToolOffered } from './callerToolOffers';
import type { ToolDefinition } from './types';

/**
 * A step whose model makes pictures or videos (#1975). Those models answer on
 * OpenRouter's image and video endpoints, which take no tools, so the step
 * offers it none: offering them would only end the step with an error. When
 * the step had tools someone chose for it (connected apps, hand-offs to other
 * steps, the tools of the app that started the run), its answer says that it
 * ran without them.
 */

export function makesPicturesOrVideos(model: Model | null | undefined): boolean {
  return model ? resolveOpenRouterMediaRoute(model).useMediaRoute : false;
}

/**
 * Which AI is offered no tools at all. In a chat an AI answers alone, the tools
 * are FLUJO's own offer; one that cannot use them would only answer with an error.
 */
export function takesNoTools(model: Model | null | undefined, flowId: string | undefined): boolean {
  return makesPicturesOrVideos(model) || (model?.supportsTools === false && isQuickChatFlowId(flowId));
}

/** Whether a person or an app chose any of these tools, as opposed to FLUJO's own helpers. */
export function hasChosenTools(tools: readonly ToolDefinition[], conversationId: string | undefined): boolean {
  return tools.some(tool => Boolean(tool.server)
    || tool.name === 'handoff' || tool.name.startsWith(HANDOFF_TOOL_PREFIX) || tool.name.startsWith(SUBFLOW_TOOL_PREFIX)
    || isCallerToolOffered(tool.name, conversationId));
}

/** Marks the step's latest answer, so the chat says the step ran without its tools. */
export function markToolsLeftOut(messages: FlujoChatMessage[] | undefined, nodeId: string | undefined): void {
  for (let index = (messages?.length ?? 0) - 1; index >= 0; index--) {
    const message = messages![index];
    if (message.depth) continue;
    if (message.role === 'user') return;
    if (message.role !== 'assistant' || message.processNodeId !== nodeId) continue;
    messages![index] = { ...message, toolsLeftOut: 'media-model' };
    return;
  }
}
