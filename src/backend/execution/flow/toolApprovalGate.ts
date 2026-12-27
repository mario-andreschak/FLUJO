import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import {
  listPendingToolCalls,
  registerPendingApproval,
  withdrawPendingApproval,
} from '@/backend/execution/flow/toolApprovalRegistry';
import { CALL_TOOL_TOOL_NAME } from '@/backend/execution/flow/toolLoading/deferredTools';
import { approvalLevelNow } from '@/backend/execution/flow/approvalSetting';
import { isCallerToolOffered } from '@/backend/execution/flow/callerToolOffers';
import { liveRunState } from '@/backend/execution/flow/handlers/reportProblemTool';
import type { ToolNameMap } from '@/backend/execution/flow/handlers/toolNamespace';
import type { SharedState } from '@/backend/execution/flow/types';
import { askedAbout, type AskingRun } from '@/backend/services/approvals/askedCall';
import type { MadeCall } from '@/backend/services/approvals/toolAction';
import { asksAtLeast } from '@/backend/services/approvals/permissions';
import type { ApprovalLevel, AskedCall, HeldToolCall, ToolDecision } from '@/shared/types/approval';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { approvalResult, plainToolName, savePendingInput, savePendingInputAnswer, takeAllowedCall, type CallOnMachine } from './pendingInputs';
import { parkRun, parkUnwatchedRun } from './runParking';

/**
 * FLUJO's one tool-approval gate (#1284, docs/architecture/tool-approval-single-gate-proposal.md).
 *
 * Every tool call FLUJO runs for a model passes here or through runFlow's
 * pause for approval, and both ask the person through the same card and the
 * same /respond route. Nothing else may approve, deny or remember a decision:
 * `flujo/single-tool-approval-gate` fails lint when other code tries.
 */

/** Approval is required, but this run has nobody who could answer. The tool did not run. */
export class ToolApprovalUnavailableError extends Error {
  readonly code = 'approval_required';
  constructor(readonly toolName: string, reason: string) {
    super(`Headless run requires approval for tool "${toolName}" but no approver is available (${reason}).`);
    this.name = 'ToolApprovalUnavailableError';
  }
}

export interface ToolApprovalCall {
  id: string;
  name: string;
  /** The name FLUJO offered the tool under, when the AI program calls it by another one. */
  offeredAs?: string;
  args: Record<string, unknown>;
  /**
   * What another machine asks a person here (#1954). The level of this chat and
   * the caller-tool rule never answer it; with nobody to ask, the gate fails instead.
   */
  asks?: AskedCall;
  /** The call on that machine. */
  standsFor?: CallOnMachine;
  /** The model's own call that runs this one, for example a program that calls a tool. */
  forToolCallId?: string;
  /** Aborts when the AI program lets go of this call: the chat is then parked with what it asked. */
  programSignal?: AbortSignal;
  /** Work beside the chat asks: none of the chat's own calls waits for the answer, and only this signal takes it back. */
  background?: { signal: AbortSignal };
}

export interface LiveDecisionOptions {
  signal?: AbortSignal;
  /** The run that asks. A helper asks on the card of the chat the person is viewing, and keeps the wait in its own. */
  askedBy?: { conversationId?: string; runId?: string };
}

function announce(conversationId: string): void {
  executionEventBus.emitterFor(conversationId)({
    type: 'run:awaiting_approval',
    pendingToolCalls: listPendingToolCalls(conversationId),
  });
}

/**
 * Save one call with the chat that asks, show it on the conversation's approval card and wait
 * for the answer, however long that takes. Rejects when the run ends first; the tool never runs then.
 */
export async function waitForLiveToolDecision(
  conversationId: string,
  toolCall: HeldToolCall,
  options: LiveDecisionOptions & Pick<ToolApprovalCall, 'standsFor' | 'forToolCallId' | 'programSignal' | 'background'> = {},
): Promise<ToolDecision> {
  const { programSignal } = options;
  const toolCallId = options.forToolCallId ?? toolCall.id;
  const signal = options.background ? options.background.signal : options.signal;
  const asking = options.background ? undefined : liveRunState(options.askedBy ?? { conversationId });
  if (signal?.aborted) throw signal.reason ?? new Error('The run stopped before approval.');
  programSignal?.throwIfAborted();
  let withdraw!: (error: unknown) => void;
  const decided = new Promise<ToolDecision>((resolve, reject) => {
    const stopWaiting = () => {
      signal?.removeEventListener('abort', onAbort);
      programSignal?.removeEventListener('abort', onLetGo);
    };
    withdraw = (error: unknown) => {
      if (!withdrawPendingApproval(conversationId, toolCall.id)) return;
      stopWaiting();
      announce(conversationId);
      reject(error);
    };
    const onAbort = () => withdraw(signal?.reason ?? new Error('The run stopped before approval.'));
    const onLetGo = bindToCurrentWorkspace(() => {
      parkRun(asking?.conversationId);
      withdraw(new Error('The AI program ended this call before a person decided.'));
    });
    // The answer always arrives later, from the /respond route, the approval
    // inbox (which lists this wait under its own receipt) or a cancel.
    registerPendingApproval(conversationId, toolCall, (decision) => {
      stopWaiting();
      resolve(decision);
    }, { background: Boolean(options.background) });
    signal?.addEventListener('abort', onAbort, { once: true });
    programSignal?.addEventListener('abort', onLetGo, { once: true });
  });
  const saved = savePendingInput(asking, {
    kind: 'approval', id: toolCall.id, toolCallId, text: plainToolName(asking, toolCall), toolCall, ...(options.standsFor ? { standsFor: options.standsFor } : {}),
  }).catch((error) => {
    withdraw(error);
    throw error;
  });
  const show = () => {
    announce(conversationId);
    parkUnwatchedRun(asking?.conversationId);
  };
  const [decision] = await Promise.all([decided, saved.then(show)]);
  await savePendingInputAnswer(asking, toolCall.id, approvalResult(decision, { toolCall, toolCallId }));
  return decision;
}

/** Whether any call of a run can wait for a person: the chat, a step rule or this computer asks. */
export const mayAskPerson = async (level: ApprovalLevel, toolNameMap: ToolNameMap = {}): Promise<boolean> =>
  level !== 'never' || Object.values(toolNameMap).some(({ requiresApproval }) => requiresApproval) || await asksAtLeast() !== 'never';

/** What a person has to decide before this call runs, whichever way it comes. A yes given before FLUJO was restarted counts once. */
export async function stillToAsk(
  call: MadeCall & { asks?: AskedCall; offeredAs?: string }, level: () => ApprovalLevel, run: AskingRun,
  { asking, callerChat }: { asking?: SharedState; /** Whose app runs its own tools, under its own approvals (#1975). */ callerChat?: string },
): Promise<AskedCall | undefined> {
  if (asking?.allowedCalls?.length && await takeAllowedCall(asking, call.name, call.args)) return undefined;
  if (call.asks) return call.asks;
  // `call_tool` only forwards to a step tool, and that call is asked about itself, with its real name and arguments (#1448).
  if (call.name === CALL_TOOL_TOOL_NAME || isCallerToolOffered(call.name, callerChat)) return undefined;
  const asks = await askedAbout({ name: call.offeredAs ?? call.name, args: call.args }, level(), run);
  const helper = asks && asking && await helperMeant(asking, call.name);
  return helper ? { ...asks, helper } : asks;
}

async function helperMeant(state: SharedState, toolName: string): Promise<string | undefined> {
  const stepId = state.subflowToolNameMap?.[toolName] ?? state.subflowDetachedToolNameMap?.[toolName];
  if (!stepId) return undefined;
  const { agentOfChat } = await import('@/backend/execution/flow/chatSetup/agentOfChat');
  return (await agentOfChat(state))?.nodes.find(({ id }) => id === stepId)?.data.label;
}

export interface LiveToolApprovalOptions extends LiveDecisionOptions {
  /** The conversation whose chat shows the card. Missing means nobody can answer. */
  conversationId?: string;
  /** The level this run started with. */
  level: ApprovalLevel;
  /**
   * A person may change the level while this run goes on: each call then
   * reads the conversation's latest saved one (approvalSetting.ts). Only for
   * runs someone is watching; a headless run keeps the one it started with.
   */
  followSetting?: boolean;
  toolNameMap?: ToolNameMap;
  /** No-approver outcome of a headless run; only `fail` changes anything here. */
  onApprovalRequired?: 'auto' | 'fail' | 'pause';
}

/**
 * The approval callback for runs that own their tool loop. A call that needs
 * approval but has nobody to ask fails instead of running: the gate never says
 * yes on its own.
 */
export function createLiveToolApproval(options: LiveToolApprovalOptions): (call: ToolApprovalCall) => Promise<ToolDecision> {
  const follows = options.followSetting === true && Boolean(options.conversationId) && (options.onApprovalRequired ?? 'auto') === 'auto';
  const levelNow = () => (follows ? approvalLevelNow(options.conversationId, options.level) : options.level);
  return async (call) => {
    const args = call.args ?? {};
    const asks = await stillToAsk({ ...call, args }, levelNow, {
      conversationId: options.askedBy?.conversationId ?? options.conversationId,
      approvalConversationId: options.conversationId,
      toolNameMap: options.toolNameMap,
    }, { asking: liveRunState(options.askedBy ?? { conversationId: options.conversationId }), callerChat: options.conversationId });
    if (!asks) return { approved: true };
    if (options.onApprovalRequired === 'fail') {
      throw new ToolApprovalUnavailableError(call.name, 'approvalPolicy: fail');
    }
    if (!options.conversationId) {
      throw new ToolApprovalUnavailableError(call.name, 'this run has no conversation to ask in');
    }
    if (liveRunState({ conversationId: options.conversationId })?.ephemeral) {
      throw new ToolApprovalUnavailableError(call.name, 'this run is not saved');
    }
    const toolCall: HeldToolCall = {
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(args) },
      asks,
    };
    return waitForLiveToolDecision(options.conversationId, toolCall, {
      signal: options.signal, askedBy: options.askedBy, standsFor: call.standsFor, forToolCallId: call.forToolCallId, programSignal: call.programSignal, background: call.background,
    });
  };
}
