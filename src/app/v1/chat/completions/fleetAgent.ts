import { randomUUID } from 'node:crypto';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { findOfferedModel } from '@/backend/services/fleet/offers';
import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';
import { isDirectModelCallsEnabled, isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';
import type { ChatIngressPermit } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { processChatCompletion } from './chatCompletionService';
import { beginExternalChatTurn } from './externalChatContinuity';
import type { FleetAgentRun } from './fleetAgentStream';
import type { ChatCompletionRequest } from './requestParser';

/**
 * A linked machine uses one of this machine's models or agents as a Fleet model (#1954): the person chats there,
 * everything runs here. A model runs as this machine's agent, the way a Quick Chat runs it, with this machine's
 * tools; an agent runs as it always does. The conversation is kept here and the next turn continues it: the asking
 * machine sends the whole chat each time and the turn joins the conversation whose history it matches (as for chat
 * apps, see externalChatContinuity). After an edit or a new answer there, the chat no longer matches and a new
 * conversation starts from the chat as sent, so nothing here is overwritten.
 *
 * Rights are those of fleet_ask: a linked machine whose link allows `models` may already ask this machine's agents,
 * which run their tools. Tool approvals follow fleet_ask too: a new conversation starts with approvals off. Any
 * other caller gets an ordinary direct model call, so "Allow direct model calls" never lets an outside program run
 * this machine's tools.
 */

const log = createLogger('app/v1/chat/completions/fleetAgent');

/** The linked machine that asks for a model as this machine's agent, or null when the request may not ask. */
export async function fleetAgentCaller(request: Request, asked: boolean): Promise<string | null> {
  if (!asked) return null;
  const principal = await readFleetPrincipal(request);
  return principal?.scopes.includes('models') ? principal.peerId : null;
}

const isModelId = (id: string) => id.startsWith('model-') || id.startsWith('policy/');

function withoutCallerTools(data: ChatCompletionRequest): ChatCompletionRequest {
  const { tools: _ignored, ...rest } = data;
  return rest;
}

/** Why the model answers without this machine's tools, or the agent run to start. */
async function planRun(data: ChatCompletionRequest): Promise<FleetAgentRun> {
  if (!isModelId(data.model)) return { kind: 'agent' };
  if (!(await isDirectModelCallsEnabled())) return { kind: 'plain' };
  if (!(await findOfferedModel(data.model))) return { kind: 'plain' };
  if (!(await isQuickChatEnabled())) return { kind: 'plain', toolsOff: 'quick-chat-off' };
  return { kind: 'agent' };
}

export async function processFleetAgentCompletion(
  data: ChatCompletionRequest,
  peerId: string,
  ingress: ChatIngressPermit,
): Promise<Response> {
  const request = withoutCallerTools(data);
  const plan = await planRun(request);
  const runPlain = (run: FleetAgentRun) => processChatCompletion(request, false, undefined, false, undefined, false, true,
    undefined, ingress, undefined, run);
  if (plan.kind === 'plain') return runPlain(plan);

  const turn = await beginExternalChatTurn({ model: `fleet-agent:${request.model}`, user: `fleet:${peerId}`, messages: request.messages });
  try {
    const conversationId = turn.conversationId ?? randomUUID();
    let run: FleetAgentRun = { kind: 'agent' };
    if (!turn.conversationId && isModelId(request.model)) {
      const model = await findOfferedModel(request.model);
      const built = model ? await buildQuickChatFlow({ conversationId, modelId: model.id }) : undefined;
      if (!built?.success) {
        log.info('A Fleet model answers without this machine\'s tools', { reason: built?.error ?? 'model gone' });
        await turn.release();
        return runPlain({ kind: 'plain', toolsOff: 'no-tools-connection' });
      }
      run = { kind: 'agent', flowDefinition: built.flow };
    }
    const response = await processChatCompletion(
      { ...request, messages: turn.messages, ...(turn.conversationId ? { appendMessages: true } : {}) },
      false, undefined, false, conversationId, false, true, undefined, ingress, turn, run,
    );
    if (response.status >= 400) await turn.release();
    return response;
  } catch (error) {
    await turn.release();
    throw error;
  }
}
