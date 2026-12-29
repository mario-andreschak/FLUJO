// The live view of a running model call: transcript messages, deltas and tool progress on the event stream.
import { FlujoChatMessage } from '@/shared/types/chat';
import type { CompletionInput, ModelStreamDelta, ModelToolProgress } from '@/backend/services/model/adapters/types';
import { commitFlowDurableMutation, type FlowDurableMutationContext } from '@/backend/execution/flow/executionAuthority';
import { isParkAbortSignal } from '../cancellation';
import { getConversationStates } from '../conversationStateRegistry';
import { appendOpenMessageDelta, clearOpenMessage, persistStreamedMessage } from './streamedAssistantMessages';
import { createReplyToolCallIds } from '../toolCallIds';
import type { EmitFn } from '@/shared/types/execution/events';
import { requireFunctionToolCalls, type FlujoFunctionToolCall } from '@/shared/types/openai';
import { toolAndAppOf } from '@/shared/utils/stepLineOf';
import type { FlowExecutionAuthority, RunRecord } from '../types';
import type { ModelCallInput } from '../types/modelHandler';
import { withAppsOfCalls } from './appsOfCalls';

/** What the live projection needs from the model call. */
export type LiveModelProjectionContext = {
  emit?: EmitFn;
  conversationId?: string;
  nodeId?: string;
  durableContext: FlowDurableMutationContext;
  executionAuthority?: FlowExecutionAuthority;
  signal?: AbortSignal;
  record?: RunRecord;
  beforeToolDispatch?: () => Promise<void>;
  toolNameMap?: ModelCallInput['toolNameMap'];
};

/**
 * Live view of a model call that is still running: transcript messages,
 * token deltas and tool progress reach the conversation's event stream as
 * they happen. Transcript messages are written in order under the run's
 * authority; finish() closes the gate before draining, so a late adapter
 * callback cannot add to a newer run.
 */
export function createLiveModelProjection(context: LiveModelProjectionContext) {
  const { emit, conversationId, nodeId, durableContext, executionAuthority, signal, record, toolNameMap } = context;
  // Live sink for self-orchestrating adapters (Claude subscription): surface
  // each assistant/tool message on the conversation's event stream AS it is
  // produced inside the adapter's agentic loop, rather than only when the whole
  // (possibly hour-long) call returns. The message carries a stable id that the
  // transcript materialization below reuses, so this live copy and the final
  // persisted copy dedupe in the UI. Emitting also keeps the frontend's
  // "no activity" timer reset while background tool calls are in flight.
  const liveMessageIds = new Set<string>();
  let acceptLiveProjection = true;
  let liveProjectionFailure: unknown;
  let liveProjectionChain: Promise<void> = Promise.resolve();
  const enqueueLiveProjection = (task: () => Promise<void>): void => {
    liveProjectionChain = liveProjectionChain.then(async () => {
      if (liveProjectionFailure) return;
      try {
        await task();
      } catch (error) {
        liveProjectionFailure = error;
      }
    });
  };
  /** What stood there when the person ended the answer stays in the chat. */
  const keepOpenWords = async (): Promise<void> => {
    const open = conversationId ? getConversationStates().get(conversationId)?.openMessage : undefined;
    if (!emit || !conversationId || !open || !liveMessageIds.has(open.id) || typeof open.content !== 'string' || !open.content.trim()) return;
    const words = open as FlujoChatMessage;
    await commitFlowDurableMutation(durableContext, async () => {
      liveMessageIds.delete(words.id);
      emit({ type: 'message', message: words, node: nodeId ? { nodeId } : undefined });
      persistStreamedMessage(conversationId, words);
    });
  };
  const finishLiveProjection = async (isEndedByPerson = false): Promise<void> => {
    // Close the callback gate before draining: an adapter that resolves and
    // then invokes a late callback cannot append to a newer generation.
    acceptLiveProjection = false;
    await liveProjectionChain;
    if (isEndedByPerson && !isParkAbortSignal(signal)) await keepOpenWords();
    for (const messageId of liveMessageIds) clearOpenMessage(conversationId, messageId);
    // A parked chat keeps the open call it asked with: what the ending program still says is not its answer.
    if (isParkAbortSignal(signal)) throw signal!.reason;
    if (liveProjectionFailure) throw liveProjectionFailure;
  };
  const flushLiveProjection = async (): Promise<void> => {
    await liveProjectionChain;
    if (liveProjectionFailure) throw liveProjectionFailure;
  };
  // The calls of a program that runs its own tool loop: which it has made and which of them began.
  const calls = new Map<string, { call: FlujoFunctionToolCall; began: boolean; tool?: string; app?: string; appShownAs?: string }>();
  let toolsAreSaved = false;
  const noteCalls = async (message: FlujoChatMessage): Promise<void> => {
    for (const call of requireFunctionToolCalls(message.tool_calls)) {
      const mcpInfo = message.mcpToolCalls?.[call.id];
      const split = mcpInfo ? undefined : toolAndAppOf({ toolName: call.function.name });
      const app = mcpInfo?.serverName ?? split?.app;
      const tool = mcpInfo?.toolName ?? (split?.app ? split.tool : undefined);
      const existing = calls.get(call.id);
      calls.set(call.id, {
        call,
        began: existing?.began ?? false,
        ...(tool ? { tool } : {}),
        ...(app ? { app } : {}),
        ...(mcpInfo?.shownAs ? { appShownAs: mcpInfo.shownAs } : {}),
      });
    }
    const ended = message.role === 'tool' ? calls.get(message.tool_call_id) : undefined;
    if (!ended) return;
    calls.delete(ended.call.id);
    if (ended.began) await record?.toolCalls([ended.call], 'completed', { durability: 'logged' });
  };
  /** The talk and the word that a call begins are on disk before the call can change anything. The first one saves the chat with the tools of this step. */
  const beforeToolDispatch = async (toolCallId?: string): Promise<void> => {
    await context.beforeToolDispatch?.();
    if (!toolCallId) return;
    await flushLiveProjection();
    const beginning = calls.get(toolCallId);
    if (!beginning || beginning.began) return;
    beginning.began = true;
    const isWritten = await record?.toolCalls([beginning.call], 'before', toolsAreSaved ? { durability: 'logged' } : {});
    toolsAreSaved ||= isWritten === true;
  };
  const onTranscriptMessage = emit
    ? (message: FlujoChatMessage) => {
        if (!acceptLiveProjection || executionAuthority?.signal.aborted || isParkAbortSignal(signal)) return;
        const withNode: FlujoChatMessage = nodeId ? { ...message, processNodeId: nodeId } : message;
        clearOpenMessage(conversationId, message.id);
        enqueueLiveProjection(async () => {
          const named = await withAppsOfCalls(withNode, toolNameMap);
          const priorCall = named.role === 'tool' ? calls.get(named.tool_call_id) : undefined;
          const nodeRef = nodeId ? { nodeId } : undefined;
          await commitFlowDurableMutation(durableContext, async () => {
            // A native partial draft with this id is now durable and must survive
            // a later failure in the same self-orchestrating run.
            liveMessageIds.delete(message.id);
            emit({ type: 'message', message: named, node: nodeRef });
            for (const call of requireFunctionToolCalls(named.tool_calls)) {
              const mcpInfo = named.mcpToolCalls?.[call.id];
              const split = mcpInfo ? undefined : toolAndAppOf({ toolName: call.function.name });
              const app = mcpInfo?.serverName ?? split?.app;
              const tool = mcpInfo?.toolName ?? (split?.app ? split.tool : undefined);
              emit({
                type: 'tool:call',
                node: nodeRef,
                toolCallId: call.id,
                name: call.function.name,
                args: call.function.arguments,
                ...(tool ? { tool } : {}),
                ...(app ? { app } : {}),
                ...(mcpInfo?.shownAs ? { appShownAs: mcpInfo.shownAs } : {}),
              });
            }
            if (named.role === 'tool') {
              const preview = typeof named.content === 'string'
                ? (named.content.length > 500 ? `${named.content.slice(0, 500)}…` : named.content)
                : '';
              emit({
                type: 'tool:result',
                node: nodeRef,
                toolCallId: named.tool_call_id,
                name: priorCall?.call.function.name ?? '',
                result: preview,
                isError: named.toolFailed === true,
                ...(priorCall?.tool ? { tool: priorCall.tool } : {}),
                ...(priorCall?.app ? { app: priorCall.app } : {}),
                ...(priorCall?.appShownAs ? { appShownAs: priorCall.appShownAs } : {}),
              });
            }
            // Fold under the SAME authority as the event.  The bus append is
            // independently fenced by conversationLog when it reaches disk.
            if (conversationId) persistStreamedMessage(conversationId, named);
          });
          await noteCalls(named);
        });
      }
    : undefined;

  // Native adapter token/tool deltas are live-only. Keep their stable ids so a
  // failed attempt can explicitly retract its transient UI drafts.
  const onModelDelta = emit
    ? (delta: ModelStreamDelta) => {
        if (!acceptLiveProjection || executionAuthority?.signal.aborted) return;
        liveMessageIds.add(delta.messageId);
        appendOpenMessageDelta(conversationId, delta, nodeId);
        emit({
          type: 'model:delta',
          messageId: delta.messageId,
          delta: delta.contentDelta,
          // Never push large base64 blobs through the live SSE channel.
          // Binary media is persisted and delivered with the durable message.
          mediaPart:
            delta.mediaPart &&
            !delta.mediaPart.data &&
            !delta.mediaPart.url?.startsWith('data:')
              ? delta.mediaPart
              : undefined,
          toolCallDelta: delta.toolCallDelta,
          node: nodeId ? { nodeId } : undefined,
        });
      }
    : undefined;

  // Claude/Codex own their tool loops inside createCompletion(), so their MCP
  // progress callbacks cannot pass through processToolCalls below. Project
  // them onto the same live event used by the ordinary tool loop.
  const onToolProgress = emit
    ? (progress: ModelToolProgress) => {
        emit({
          type: 'tool:progress',
          toolCallId: progress.toolCallId,
          name: progress.name,
          progress: progress.progress,
          total: progress.total,
          message: progress.message,
          node: nodeId ? { nodeId } : undefined,
        });
      }
    : undefined;

  /** What the model call is doing besides answering: waiting, making room, starting again. */
  const modelStatusSink = (node: { nodeId: string; nodeName: string }, shouldAbort: (() => boolean) | undefined): NonNullable<CompletionInput['onSessionEvent']> =>
    event => {
      if (!acceptLiveProjection || (event.kind !== 'accounting' && shouldAbort?.())) return;
      enqueueLiveProjection(async () => {
        await executionAuthority?.assertCurrent();
        emit?.({ type: 'model:status', node, ...event });
      });
    };

  return {
    /** Ids of live-only drafts that no durable message has confirmed yet. */
    liveMessageIds,
    finish: finishLiveProjection,
    flush: flushLiveProjection,
    onTranscriptMessage,
    onModelDelta,
    onToolProgress,
    beforeToolDispatch,
    modelStatusSink,
  };
}

/**
 * The live pieces of one attempt at a model call, with the tool-call ids the
 * finished reply gets too. Blank leading pieces are not an answer: they are
 * withheld until visible content arrives, so an empty or length response can be
 * tried again without leaving a blank assistant draft. That buffer is bounded;
 * the final message still retains the provider's complete content.
 */
export function createAttemptDeltas(
  history: readonly FlujoChatMessage[],
  output: { started: () => boolean; start: () => void },
  send: ((delta: ModelStreamDelta) => void) | undefined,
) {
  const toolCallIds = createReplyToolCallIds(history);
  let pendingWhitespace: ModelStreamDelta | undefined;
  const onModelDelta = send
    ? (received: ModelStreamDelta) => {
        const delta = toolCallIds.delta(received);
        if (!output.started() && !delta.mediaPart && !delta.toolCallDelta && !delta.contentDelta?.trim()) {
          const prefix = pendingWhitespace?.messageId === delta.messageId ? pendingWhitespace.contentDelta ?? '' : '';
          pendingWhitespace = { messageId: delta.messageId, contentDelta: (prefix + (delta.contentDelta ?? '')).slice(0, 8192) };
          return;
        }
        output.start();
        if (pendingWhitespace?.messageId === delta.messageId && pendingWhitespace.contentDelta) send(pendingWhitespace);
        pendingWhitespace = undefined;
        send(delta);
      }
    : undefined;
  return { onModelDelta, finishedToolCalls: toolCallIds.finished };
}
