import type OpenAI from 'openai';
import type { SharedState, ToolDefinition } from '../types';
import type { EmitFn, RawExecutionEvent } from '@/shared/types/execution/events';
import { withOutput } from '@/shared/utils/stoppedCall';
import { cancelToolCall } from '../toolCancelRegistry';
import { liveRunState } from './reportProblemTool';
import { offeredFunctionCallName } from './toolNamespace';

/**
 * A tool call the model made that is still running after HAND_BACK_AFTER_MS
 * answers the model with a "still running" note instead of holding the whole
 * turn. The call keeps running; the model decides what to do next with
 * `wait_tool_call` (its result, or how it is doing) and `cancel_tool_call`.
 * Those two tools are offered from the first hand-back in a conversation on,
 * so tool lists that never needed them stay unchanged. A handed-back call ends
 * with its run, and Stop cancels it like any running call. One that asked a
 * linked machine goes on after FLUJO was restarted, as that machine kept its run.
 *
 * While the person is being asked something, no call is handed back and
 * `wait_tool_call` goes on waiting: the question would vanish with the turn
 * before the person could answer it.
 */

export const HAND_BACK_AFTER_MS = 150_000;
export const WAIT_TOOL_CALL_TOOL_NAME = 'wait_tool_call';
export const CANCEL_TOOL_CALL_TOOL_NAME = 'cancel_tool_call';

const DEFAULT_WAIT_SECONDS = 60;
/** Milliseconds, or the moment a test chooses, after which a call answers "still running". */
type HandBackAfter = number | (() => Promise<unknown>);
let handBackAfter: HandBackAfter = HAND_BACK_AFTER_MS;

/** Test seam: when a running call answers "still running" instead of the real clock. */
export function _setHandBackAfterForTests(after: HandBackAfter = HAND_BACK_AFTER_MS): void {
  handBackAfter = after;
}

interface RunningCall {
  toolCallId: string;
  name: string;
  startedAt: number;
  latestOutput: string;
  handedBack: boolean;
  done: boolean;
  content?: string;
  finished: Promise<void>;
  /** Whether the person is being asked something that calls of this chat wait for. */
  waitsForPerson: () => boolean;
}

const globalRegistry = globalThis as typeof globalThis & {
  __flujoHandedBackCalls?: Map<string, Map<string, RunningCall>>;
  __flujoHandBackArmed?: Set<string>;
};
const calls = globalRegistry.__flujoHandedBackCalls ?? (globalRegistry.__flujoHandedBackCalls = new Map());
const armed = globalRegistry.__flujoHandBackArmed ?? (globalRegistry.__flujoHandBackArmed = new Set());

function callsOf(conversationId: string): Map<string, RunningCall> {
  let perConversation = calls.get(conversationId);
  if (!perConversation) {
    perConversation = new Map();
    calls.set(conversationId, perConversation);
  }
  return perConversation;
}

function forget(conversationId: string, toolCallId: string): void {
  const perConversation = calls.get(conversationId);
  perConversation?.delete(toolCallId);
  if (perConversation?.size === 0) calls.delete(conversationId);
}

export function isHandBackToolName(name: string): boolean {
  return name === WAIT_TOOL_CALL_TOOL_NAME || name === CANCEL_TOOL_CALL_TOOL_NAME;
}

/** Whether this conversation has had a handed-back call, so its steps offer the two tools. */
export function offersHandBackTools(conversationId: string | undefined): boolean {
  return Boolean(conversationId && (armed.has(conversationId) || liveRunState({ conversationId })?.linkedCalls));
}

/** A call to a linked machine that was handed back before FLUJO was restarted. Made once more, it gets what was done there. */
export function callFromBeforeRestart(conversationId: string, toolCallId: unknown): OpenAI.ChatCompletionMessageFunctionToolCall | undefined {
  const state = liveRunState({ conversationId });
  if (typeof toolCallId !== 'string' || calls.get(conversationId)?.has(toolCallId) || !state?.linkedCalls?.[toolCallId]) return undefined;
  for (const message of state.messages) {
    if (message.role !== 'assistant') continue;
    const call = (message.tool_calls ?? []).find(({ id }) => id === toolCallId);
    if (call?.type !== 'function') continue;
    const name = state.offeredToolNames?.includes(call.function.name)
      ? call.function.name
      : offeredFunctionCallName(state.toolNameMap, call.function.name, message.mcpToolCalls?.[call.id]);
    return name === call.function.name ? call : { ...call, function: { ...call.function, name } };
  }
  return undefined;
}

/** A call that waited for one to a linked machine when FLUJO was closed. Made once more, it waits for it again. */
export function waitsForLinkedCall({ linkedCalls = {} }: Pick<SharedState, 'linkedCalls'>, { name, arguments: args }: { name: string; arguments: string }): boolean {
  return isHandBackToolName(name) && Object.keys(linkedCalls).some((id) => args.includes(id));
}

/** Records the newest progress of a running call, for the note and for `wait_tool_call`. */
export function withHandBackProgress(conversationId: string, emit: EmitFn): EmitFn {
  return (event: RawExecutionEvent) => {
    if (event.type === 'tool:progress' && event.message) {
      const call = calls.get(conversationId)?.get(event.toolCallId);
      if (call) call.latestOutput = withOutput(call.latestOutput, event.message);
    }
    return emit(event);
  };
}

/** Calls `onEnd` after `ms`, and later while the person is being asked something. Returns how to stop it. */
function limitWithoutPerson(ms: number, waitsForPerson: () => boolean, onEnd: () => void): () => void {
  let timer = setTimeout(function check() {
    if (waitsForPerson()) timer = setTimeout(check, ms);
    else onEnd();
  }, ms);
  return () => clearTimeout(timer);
}

interface CallToRun {
  conversationId: string;
  toolCallId: string;
  name: string;
  run: () => Promise<void>;
  contentOf: () => string;
  waitsForPerson: () => boolean;
}

function begin({ conversationId, toolCallId, name, run, contentOf, waitsForPerson }: CallToRun, handedBack: boolean): { call: RunningCall; running: Promise<void> } {
  const call: RunningCall = {
    toolCallId, name, startedAt: Date.now(), latestOutput: '', handedBack, done: false, finished: Promise.resolve(), waitsForPerson,
  };
  callsOf(conversationId).set(toolCallId, call);
  const running = run();
  call.finished = running.then(
    () => { call.content = contentOf(); },
    (error: unknown) => { call.content = `Error: ${error instanceof Error ? error.message : String(error)}`; },
  ).finally(() => {
    call.done = true;
    if (!call.handedBack) forget(conversationId, toolCallId);
  });
  return { call, running };
}

/** Runs a call that was handed back already. */
export function runHandedBack(options: CallToRun): void {
  begin(options, true);
  armed.add(options.conversationId);
}

/**
 * Runs one tool call. Resolves when it finishes, or after `afterMs` with
 * `handedBack: true` while it keeps running; `contentOf` reads its tool
 * message once it is done.
 */
export async function runOrHandBack(options: CallToRun & { afterMs?: number }): Promise<{ handedBack: boolean }> {
  const { conversationId } = options;
  const { call, running } = begin(options, false);
  let stopLimit: (() => void) | undefined;
  const after = options.afterMs ?? handBackAfter;
  const handBack = typeof after === 'number'
    ? new Promise<'handedBack'>((resolve) => { stopLimit = limitWithoutPerson(after, options.waitsForPerson, () => resolve('handedBack')); })
    : after().then(() => 'handedBack' as const);
  const settled = running.then(() => 'done' as const, () => 'done' as const);
  const first = await Promise.race([settled, handBack]).finally(() => stopLimit?.());
  if (first === 'done' || call.done) {
    await running;
    return { handedBack: false };
  }
  call.handedBack = true;
  armed.add(conversationId);
  return { handedBack: true };
}

/** The tool message the model gets for a call that is still running. */
export function handedBackNote(conversationId: string, toolCallId: string): string {
  const call = calls.get(conversationId)?.get(toolCallId);
  return JSON.stringify({
    running: true,
    toolCallId,
    tool: call?.name,
    elapsedSeconds: call ? Math.round((Date.now() - call.startedAt) / 1000) : undefined,
    ...(call?.latestOutput ? { latestOutput: call.latestOutput } : {}),
    hint: `This tool is still running. Call ${WAIT_TOOL_CALL_TOOL_NAME} with this toolCallId to get its result `
      + `(it waits up to "timeout" seconds, default ${DEFAULT_WAIT_SECONDS}, and then tells you how the call is doing), `
      + `or ${CANCEL_TOOL_CALL_TOOL_NAME} to stop it. It is stopped when this run ends.`,
  });
}

export function buildHandBackTools(): ToolDefinition[] {
  const toolCallId = { type: 'string', description: 'The toolCallId from the "still running" answer.' };
  return [
    {
      name: WAIT_TOOL_CALL_TOOL_NAME,
      description:
        'Wait for a tool call that answered "still running". Returns its real result as soon as it finishes; '
        + 'after "timeout" seconds it returns running:true with the time so far and its newest output, '
        + 'so you can decide to wait again, do something else, or cancel it.',
      inputSchema: {
        type: 'object',
        properties: {
          toolCallId,
          timeout: { type: 'number', description: `Seconds to wait at most (default ${DEFAULT_WAIT_SECONDS}).` },
        },
        required: ['toolCallId'],
      },
    },
    {
      name: CANCEL_TOOL_CALL_TOOL_NAME,
      description: 'Stop a tool call that answered "still running".',
      inputSchema: { type: 'object', properties: { toolCallId }, required: ['toolCallId'] },
    },
  ];
}

function unknownCall(toolCallId: string): string {
  return JSON.stringify({
    error: `No running tool call "${toolCallId}" in this conversation. It may have ended with an earlier run, `
      + 'its result was already returned, or FLUJO restarted. Run the tool again if you still need its result.',
  });
}

export async function executeHandBackTool(
  name: string,
  args: Record<string, unknown>,
  conversationId: string,
  signal?: AbortSignal,
): Promise<{ success: boolean; content: string }> {
  const toolCallId = typeof args.toolCallId === 'string' ? args.toolCallId : '';
  const call = calls.get(conversationId)?.get(toolCallId);
  if (!call) return { success: false, content: unknownCall(toolCallId) };

  if (name === CANCEL_TOOL_CALL_TOOL_NAME) {
    const cancelled = !call.done && cancelToolCall(conversationId, toolCallId, 'ai');
    return {
      success: true,
      content: JSON.stringify(call.done
        ? { cancelled: false, finished: true, hint: `It already finished: call ${WAIT_TOOL_CALL_TOOL_NAME} for its result.` }
        : cancelled
          ? { cancelled: true, hint: `Call ${WAIT_TOOL_CALL_TOOL_NAME} to see how it ended.` }
          : { cancelled: false, hint: 'This kind of tool cannot be stopped on its own; it ends with this run or its own time limit.' }),
    };
  }

  const timeoutSeconds = typeof args.timeout === 'number' && args.timeout > 0 ? args.timeout : DEFAULT_WAIT_SECONDS;
  let stopLimit: (() => void) | undefined;
  let onAbort: (() => void) | undefined;
  await Promise.race([
    call.finished,
    new Promise<void>((resolve) => { stopLimit = limitWithoutPerson(timeoutSeconds * 1000, call.waitsForPerson, resolve); }),
    new Promise<void>((resolve) => {
      onAbort = resolve;
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
  ]).finally(() => {
    stopLimit?.();
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  });
  if (call.done) {
    forget(conversationId, toolCallId);
    return { success: true, content: call.content ?? '' };
  }
  return { success: true, content: handedBackNote(conversationId, toolCallId) };
}

/** Stops every handed-back call of a conversation whose run ended; their results are no longer read. */
export function cancelHandedBackCalls(conversationId: string): number {
  const perConversation = calls.get(conversationId);
  if (!perConversation) return 0;
  let cancelled = 0;
  for (const call of perConversation.values()) {
    if (!call.handedBack) continue;
    if (!call.done && cancelToolCall(conversationId, call.toolCallId)) cancelled++;
    perConversation.delete(call.toolCallId);
  }
  if (perConversation.size === 0) calls.delete(conversationId);
  return cancelled;
}
