import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { findOfferedModel } from '@/backend/services/fleet/offers';
import { buildQuickChatFlow, type BuildQuickChatResult } from '@/backend/services/flow/quickChat';
import { isDirectModelCallsEnabled, isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';
import type { ChatIngressPermit } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { processChatCompletion } from './chatCompletionService';
import { beginExternalChatTurn } from './externalChatContinuity';
import type { FleetAgentRun } from '@/app/v1/agentRuns/fleetRun';
import type { ChatCompletionRequest } from './requestParser';

/**
 * A linked machine uses one of this machine's models or agents as a Fleet model (#1954): the person chats there,
 * everything runs here. A model runs as this machine's agent, the way a Quick Chat runs it, with this machine's
 * tools; an agent runs as it always does. The conversation is kept here and the next turn continues it: the asking
 * machine sends the whole chat each time and the turn joins the conversation whose history it matches (as for chat
 * apps, see externalChatContinuity). After an edit or a new answer there, the chat no longer matches and a new
 * conversation starts from the chat as sent, so nothing here is overwritten.
 *
 * Rights are those of fleet_ask: a linked machine whose link allows `models` (or `impersonate`, which allows
 * everything) may already ask this machine's agents, which run their tools. Tool approvals follow the asking chat's
 * "Require tool approvals" setting (`metadata.requireApproval`): when it is on, the run here waits for the person to
 * allow each tool in this machine's chat. Any other caller gets an ordinary direct model call, so "Allow direct model
 * calls" never lets an outside program run this machine's tools.
 */

const log = createLogger('app/v1/chat/completions/fleetAgent');

/** The linked machine that asks for a model as this machine's agent, or null when the request may not ask. */
export async function fleetAgentCaller(request: Request, asked: boolean): Promise<string | null> {
  if (!asked) return null;
  const principal = await readFleetPrincipal(request);
  if (!principal) return null;
  return principal.scopes.includes('models') || principal.scopes.includes('impersonate') ? principal.peerId : null;
}

const isModelId = (id: string) => id.startsWith('model-') || id.startsWith('policy/');

/** Waits before each try to set up the model's Quick Chat while this machine cannot read its tool servers yet. */
const SETUP_WAITS_MS = [0, 1_000, 3_000];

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

/** The model's Quick Chat here. A failure to read this machine's tool servers is tried again a few times first. */
async function setUpQuickChat(conversationId: string, callAs: string): Promise<BuildQuickChatResult> {
  let built: BuildQuickChatResult = { success: false, error: 'This machine no longer offers this model.', statusCode: 404 };
  for (const wait of SETUP_WAITS_MS) {
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    const model = await findOfferedModel(callAs);
    if (!model) return { success: false, error: 'This machine no longer offers this model.', statusCode: 404 };
    built = await buildQuickChatFlow({ conversationId, modelId: model.id });
    if (built.success || built.statusCode !== 503) return built;
  }
  return built;
}

function setupProblem(built: Extract<BuildQuickChatResult, { success: false }>): Response {
  const busy = built.statusCode === 503;
  return NextResponse.json({
    error: {
      message: busy ? `${built.error} This machine could not read its tool servers just now; try again in a moment.` : built.error,
      type: busy ? 'api_error' : 'invalid_request_error',
      code: busy ? 'fleet_agent_unavailable' : built.statusCode === 404 ? 'model_not_found' : 'fleet_agent_refused',
      ...(busy ? { retry_after: 10 } : {}),
    },
  }, { status: built.statusCode, ...(busy ? { headers: { 'Retry-After': '10' } } : {}) });
}

export async function processFleetAgentCompletion(
  data: ChatCompletionRequest,
  peerId: string,
  ingress: ChatIngressPermit,
  requireApproval?: boolean,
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
      const built = await setUpQuickChat(conversationId, request.model);
      if (!built.success) {
        await turn.release();
        if (built.needsFlujoConnection) {
          log.info('A Fleet model answers without this machine\'s tools: the FLUJO connection is off here');
          return runPlain({ kind: 'plain', toolsOff: 'no-tools-connection' });
        }
        log.warn('A Fleet model could not start its Quick Chat here', { status: built.statusCode });
        return setupProblem(built);
      }
      run = { kind: 'agent', flowDefinition: built.flow };
    }
    const response = await processChatCompletion(
      { ...request, messages: turn.messages, ...(turn.conversationId ? { appendMessages: true } : {}) },
      false, requireApproval, false, conversationId, false, true, undefined, ingress, turn, run,
    );
    if (response.status >= 400) await turn.release();
    return response;
  } catch (error) {
    await turn.release();
    throw error;
  }
}
