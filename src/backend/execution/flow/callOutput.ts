// What a call under way has said so far. If FLUJO is closed before the call ends, nobody knows more about it than this.
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { isStatusLine } from '@/shared/utils/statusLine';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { appendRawForState } from './conversationLog';
import { getConversationStates } from './conversationStateRegistry';

const log = createLogger('backend/execution/flow/callOutput');

const LAST_CHARS = 2_000;
/** What was said later than this before FLUJO was killed is lost. A call that ends sooner writes nothing. */
const WRITTEN_AFTER_MS = 5_000;

/** The end of the output with one more message. A repeated "[still running …]" line takes the place of the one before. */
export function withOutput(previous: string, message: string): string {
  const status = message.trim();
  const lines = previous.split('\n');
  const endsWithStatus = isStatusLine(lines.at(-1)!);
  if (!isStatusLine(status)) return (endsWithStatus ? `${previous}\n${message}` : previous + message).slice(-LAST_CHARS);
  const said = endsWithStatus ? lines.slice(0, -1).join('\n') : previous;
  return `${said}${said && !said.endsWith('\n') ? '\n' : ''}${status}`.slice(-LAST_CHARS);
}

const unwritten = new Set<string>();

function callUnderWay(conversationId: string, toolCallId: string) {
  const state = getConversationStates().get(conversationId);
  const call = state?.recovery?.startedTools?.find((tool) => tool.toolCallId === toolCallId);
  return state && call && { state, call };
}

async function write(conversationId: string, toolCallId: string): Promise<void> {
  const { state, call } = callUnderWay(conversationId, toolCallId) ?? {};
  if (!state || !call?.output) return;
  try {
    await appendRawForState(state, [{ type: 'tool:output', toolCallId, output: call.output }]);
  } catch (error) {
    log.warn('Could not keep what a call has said so far', { conversationId, error });
  }
}

/** Keeps the output of a call nobody could safely repeat with the chat, while the call goes on. */
export function keepOutput(event: ExecutionEvent): void {
  if (event.type !== 'tool:progress' || event.depth || !event.message) return;
  const { conversationId, toolCallId, message } = event;
  const { call } = callUnderWay(conversationId, toolCallId) ?? {};
  if (!call) return;
  call.output = withOutput(call.output ?? '', message);
  const key = workspaceCacheKey(conversationId, toolCallId);
  if (unwritten.has(key)) return;
  unwritten.add(key);
  setTimeout(() => {
    unwritten.delete(key);
    void write(conversationId, toolCallId);
  }, WRITTEN_AFTER_MS).unref();
}
