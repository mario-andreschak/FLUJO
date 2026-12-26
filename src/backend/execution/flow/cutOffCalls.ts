// Calls that ran when FLUJO was closed. Nobody knows whether they happened. The AI hears that and looks for itself; only
// where a second time could hurt somebody outside does the person say it (docs/architecture/goes-on-by-itself.md).
import path from 'node:path';
import type OpenAI from 'openai';
import { mayReachOthers } from '@/backend/services/approvals/askedCall';
import { stricterLevel } from '@/backend/services/approvals/needsApproval';
import { asksAtLeast } from '@/backend/services/approvals/permissions';
import { shadowRepoService } from '@/backend/services/snapshot/ShadowRepoService';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { CutOffCall } from '@/shared/types/chatPage';
import type { RecoveryToolEffect } from '@/shared/types/execution/events';
import { createLogger } from '@/utils/logger';
import { levelForBatch } from './approvalSetting';
import { askWhetherItHappened, giveOpenCall } from './pendingInputs';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/cutOffCalls');

type Call = OpenAI.ChatCompletionMessageFunctionToolCall;

const NAMED_FILES = 50;

/** What is different in the folders of the step since it began. A folder whose saved state is gone says nothing. */
async function changesSince(folders: Record<string, string> = {}): Promise<Pick<CutOffCall, 'files' | 'fileCount'>> {
  const changed = await Promise.all(Object.entries(folders).map(([root, state]) => shadowRepoService.compare(root, state).then(
    ({ changed: files }) => files.map((file) => path.join(root, file.path)),
    (error: unknown) => {
      log.warn('Could not see what a call that was cut off had changed', { root, error });
      return [];
    },
  )));
  const files = changed.flat();
  return files.length > 0 ? { files: files.slice(0, NAMED_FILES), fileCount: files.length } : {};
}

const LOOK_FIRST = ' If it only reads, make it again. Otherwise look first what it has done and whether what it started still runs, '
  + 'and do only what is missing. If you cannot find that out and a second time would reach somebody else, such as a message or a '
  + 'payment, do not do it again and say so in your answer.';

/** `advice`: what the AI that made the call is to do. No AI reads the result of a Static step right away. */
function whatIsKnown({ output, files = [], fileCount = files.length }: CutOffCall, advice: string): string {
  return [
    `FLUJO was closed while this call ran, so nobody knows whether it finished.${advice}`,
    ...(output ? [`The last it said:\n${output}`] : []),
    ...(files.length > 0 ? [`Files that changed since your step began:\n${[...files, ...(fileCount > files.length ? [`and ${fileCount - files.length} more`] : [])].join('\n')}`] : []),
  ].join('\n\n');
}

async function mustPersonSay(state: SharedState, calls: Call[]): Promise<Set<string>> {
  if (calls.length === 0 || stricterLevel(levelForBatch(state), await asksAtLeast()) === 'never') return new Set();
  const madeTo = Object.assign({}, ...state.messages.map(({ mcpToolCalls }) => mcpToolCalls)) as NonNullable<FlujoChatMessage['mcpToolCalls']>;
  const reach = await Promise.all(calls.map((call) => mayReachOthers(call.function, state, madeTo[call.id]).catch((error) => {
    log.warn('Could not tell what a call does that was cut off; the person is asked', { conversationId: state.conversationId, error });
    return true;
  })));
  return new Set(calls.flatMap(({ id }, index) => reach[index] ? [id] : []));
}

/** Tells the AI of each call, or asks the person. True when the AI has something new to read. */
export async function settleCutOffCalls(state: SharedState, calls: Call[], began: ReadonlyMap<string, RecoveryToolEffect>): Promise<boolean> {
  const { folders, updatedAt } = state.recovery!;
  const [asks, changes] = await Promise.all([mustPersonSay(state, calls), calls.length > 0 ? changesSince(folders) : {}]);
  for (const call of calls) {
    const { startedAt = updatedAt, output } = began.get(call.id)!;
    const cutOff: CutOffCall = { startedAt, ...(output ? { output } : {}), ...changes };
    if (asks.has(call.id)) askWhetherItHappened(state, call, cutOff);
    else giveOpenCall(state, call, {
      content: whatIsKnown(cutOff, state.staticHold?.toolCallId === call.id ? '' : LOOK_FIRST), toolFailed: true,
    });
  }
  return calls.length > asks.size;
}
