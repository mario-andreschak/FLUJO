// The run of an automation can stand still and go on by itself: after FLUJO was closed, and while its AI takes no work
// (docs/architecture/goes-on-by-itself.md). For the automation it is one run, from its start to its end.
import { watchConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { pausedUntil, shownStatus } from '@/backend/execution/flow/pendingInputs';
import type { FlowRunResult } from '@/backend/execution/flow/runFlowContract';
import { describeRunError } from '@/backend/execution/flow/runFlowResult';
import { completedOutputFromState } from '@/backend/execution/flow/subflowRecovery';
import type { SharedState } from '@/backend/execution/flow/types';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { getPersonaFlowDispatch, type PersonaFlowDispatchRecord } from '@/backend/services/enduringAgents/personaDispatcher';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace } from '@/utils/workspace';

const FIRST_LOOK_MS = 50;
const LAST_LOOK_MS = 5_000;

/** Ends each wait when this work is saved. Another process may save it too, so it also ends by itself, less and less often. */
function followDispatch(id: string) {
  const workspace = getCurrentWorkspace();
  let isSaved = false;
  let wake = () => {};
  let pause = FIRST_LOOK_MS;
  const stop = onStoredChange((change) => {
    if (change.id !== id || change.collection !== ENDURING_AGENT_COLLECTIONS.flowDispatches || change.workspace !== workspace) return;
    isSaved = true;
    wake();
  });
  return {
    stop,
    async savedAgain(): Promise<void> {
      let timer: NodeJS.Timeout | undefined;
      if (!isSaved) await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, pause);
      });
      clearTimeout(timer);
      pause = isSaved ? FIRST_LOOK_MS : Math.min(pause * 2, LAST_LOOK_MS);
      isSaved = false;
    },
  };
}

/** The chat once it is so. Undefined when it is not saved. */
async function chatOnce(conversationId: string, isSo: (status: SharedState['status']) => boolean): Promise<SharedState | undefined> {
  for (;;) {
    let stop!: () => void;
    const changed = new Promise<void>((resolve) => {
      stop = watchConversationIndex((id) => { if (id === conversationId) resolve(); });
    });
    try {
      const chat = await loadConversationState(conversationId);
      if (!chat || isSo(shownStatus(chat))) return chat;
      await changed;
    } finally {
      stop();
    }
  }
}

/** The chat once nothing goes on in it by itself any more: it ended or needs the person. */
const chatAtRest = (conversationId: string) => chatOnce(conversationId, status => status !== 'running');

/** The person has answered what this chat asked, or stopped or deleted it. */
export async function whenAnswered(conversationId: string): Promise<void> {
  await chatOnce(conversationId, status => status !== 'awaiting_tool_approval' && status !== 'paused_debug');
}

/** What the run of this chat came to, once it is at rest. Undefined when the chat was not saved. */
export async function resultAtRest(conversationId: string): Promise<FlowRunResult | undefined> {
  const chat = await chatAtRest(conversationId);
  if (!chat) return undefined;
  const { errorMessage, errorDetails, statusCode } = describeRunError(chat);
  const isError = chat.status === 'error';
  return {
    status: chat.status as FlowRunResult['status'],
    conversationId,
    runId: chat.logicalRunId ?? conversationId,
    outputText: isError ? '' : completedOutputFromState(chat).outputText,
    messages: chat.messages,
    usage: chat.usage,
    pendingToolCalls: chat.pendingToolCalls,
    problemReports: chat.problemReports,
    ...(isError ? { error: { message: errorMessage, details: errorDetails, statusCode } } : {}),
    sharedState: chat,
  };
}

/** A run that stands still because its AI takes no work is not over yet. */
export async function whenAtRest(result: FlowRunResult): Promise<FlowRunResult> {
  if (pausedUntil(result.sharedState) === undefined) return result;
  return await resultAtRest(result.conversationId)
    ?? { ...result, status: 'error', error: { message: 'The chat of this run was deleted.', statusCode: 410 } };
}

/** The work of an agent with memory once its question is answered. Undefined when its chat was deleted. */
export async function dispatchOnceAnswered(id: string, conversationId: string): Promise<PersonaFlowDispatchRecord | undefined> {
  const { savedAgain, stop } = followDispatch(id);
  try {
    for (;;) {
      const chat = await chatOnce(conversationId, status => status !== 'awaiting_tool_approval');
      const dispatch = await getPersonaFlowDispatch(id);
      if (!chat || !dispatch) return undefined;
      if (dispatch.state !== 'waiting' || dispatch.waitingReason !== 'approval') return dispatch;
      await savedAgain();
    }
  } finally {
    stop();
  }
}

/** The same for the work of an agent with memory. */
export async function dispatchAtRest(started: PersonaFlowDispatchRecord): Promise<PersonaFlowDispatchRecord> {
  const { savedAgain, stop } = followDispatch(started.id);
  let dispatch = started;
  try {
    for (;;) {
      const goesOn = dispatch.state === 'queued' || dispatch.state === 'running'
        || (dispatch.state === 'waiting' && (dispatch.waitingReason === 'delivery' || dispatch.waitingReason === 'interrupted'));
      if (!goesOn) {
        const chatId = dispatch.state === 'waiting' && dispatch.waitingReason === 'approval' ? dispatch.outcome?.conversationId : undefined;
        const chat = chatId ? await loadConversationState(chatId) : undefined;
        if (!chat || shownStatus(chat) !== 'running') return dispatch;
        await chatAtRest(chatId!);
      }
      await savedAgain();
      const current = await getPersonaFlowDispatch(dispatch.id);
      if (!current) throw new Error(`Persona dispatch ${dispatch.id} disappeared.`);
      dispatch = current;
    }
  } finally {
    stop();
  }
}
