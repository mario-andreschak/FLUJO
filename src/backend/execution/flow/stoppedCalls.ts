import type { FlujoChatMessage } from '@/shared/types/chat';
import { CallStopped, stoppedCallText } from '@/shared/utils/stoppedCall';
import { repairDanglingToolCalls } from './conversationLog';
import type { SharedState } from './types';

/** Answers the calls a stopped run leaves open with what is known about each. Returns the answers. Without a `reason` the person stopped it. */
export function answerStoppedCalls(state: SharedState, reason: unknown = new CallStopped('person')): FlujoChatMessage[] {
  const outputs = new Map(state.recovery?.startedTools?.map(({ toolCallId, output = '' }) => [toolCallId, output]));
  return repairDanglingToolCalls(state, ({ id, function: { name } }) => stoppedCallText(name, reason, outputs.get(id)));
}
