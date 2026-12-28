import { randomUUID } from 'node:crypto';
import { personOf } from '@/backend/services/accounts/person';
import { copyFolderOfChat } from '@/backend/services/projects/chatFolder';
import { copyRunResourceToConversation, deleteRunResources, listRunResources } from '@/backend/services/runResources';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';
import type { StorageKey } from '@/shared/types/storage';
import { withoutWayBack } from '@/shared/utils/changedFilesInTalk';
import { DEFAULT_CONVERSATION_TITLE } from '@/utils/shared/conversationTitle';
import { isConversationDeleted } from './cancellation';
import { checkpointsForCopy } from './context/checkpointsForCopy';
import { knownConversationSummaries } from './conversationIndex';
import { setupForCopy } from './chatSetup/setupOfChat';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { restoreConversationFile } from './conversationFiles';
import { appendAsOne, deleteConversationLog, withConversationLogEvents } from './conversationLog';
import { bringToRest } from './interruptedRun';
import { loadConversationStateReadOnly } from './loadConversationState';
import { persistConversationState } from './persistConversationState';
import { stepStateUpTo } from './recoveryRecord';
import { eventsOfShownMessages, isInModelContext, shownMessages } from './shownMessages';
import type { SharedState } from './types';

/** So many messages go into the log at a time. Other chats go on in between. */
const MESSAGES_AT_ONCE = 1000;

async function logShownMessages(state: SharedState, shown: readonly FlujoChatMessage[]): Promise<void> {
  for (let at = 0; at < shown.length; at += MESSAGES_AT_ONCE) {
    await appendAsOne(state, eventsOfShownMessages(shown.slice(at, at + MESSAGES_AT_ONCE).map(withoutWayBack)));
  }
}

const isChat = (value: Record<string, unknown>): value is Record<string, unknown> & SharedState =>
  typeof value.conversationId === 'string' && Array.isArray(value.messages);

/** Saves a chat from a backup, at rest. `shown` is all it shows, when that is more than its AI is given. */
export async function restoreConversation(conversationId: string, chat: Record<string, unknown>, shown: readonly FlujoChatMessage[] = []): Promise<void> {
  if (isChat(chat)) {
    await logShownMessages(chat, shown);
    await bringToRest(chat);
  }
  await restoreConversationFile(conversationId, chat);
}

interface Copy {
  /** The id the copy gets. Asked for it again, the answer is the copy that is there. */
  id?: string;
  title?: string;
  /** It is another version of the same chat, in which the person corrects this message. */
  corrects?: string;
  /** The person asks that message again as it is. */
  again?: boolean;
  /** Files changed by the answer that is being asked again. */
  answerAgainFiles?: ChangedFileInTalk[];
}

/** What the person makes out of a chat is found again by its name: "Trip", "Trip 2", "Trip 3". */
async function nextName({ title, branchOf }: Readonly<SharedState>): Promise<string> {
  const name = (branchOf ? title?.replace(/ \d+$/, '') : title) || DEFAULT_CONVERSATION_TITLE;
  const taken = new Set((await knownConversationSummaries()).map(chat => chat.title));
  let number = 2;
  while (taken.has(`${name} ${number}`)) number += 1;
  return `${name} ${number}`;
}

type Origin = Pick<SharedState, 'title' | 'firstWordsTitle' | 'branchOf' | 'versionOf' | 'isTry' | 'author'>;

async function originOf(source: Readonly<SharedState>, part: readonly FlujoChatMessage[], { title, corrects, again, answerAgainFiles }: Copy): Promise<Origin> {
  const chat = source.conversationId!;
  if (corrects) {
    const { title: sameTitle, firstWordsTitle, branchOf, versionOf, isTry, author } = source;
    return { title: sameTitle, firstWordsTitle, branchOf, isTry, author, versionOf: {
      first: versionOf?.first ?? chat, chat, replaces: corrects,
      ...(again ? { again } : {}),
      ...(again && answerAgainFiles?.length ? { answerAgainFiles } : {}),
    } };
  }
  const name = title ?? await nextName(source);
  const upTo = part.at(-1)?.id;
  const author = await personOf();
  return { title: name, ...(author ? { author } : {}), ...(title ? {} : { firstWordsTitle: name }), ...(upTo ? { branchOf: { chat, title: source.title, upTo } } : {}) };
}

/** Copies `part` of what a chat shows into a new chat. The copy exists once its last file is written. */
export async function copyConversation(
  source: Readonly<SharedState>, part: readonly FlujoChatMessage[], { id = randomUUID(), ...copy }: Copy = {},
): Promise<string> {
  return withConversationExecutionLock(id, async () => {
    if (!isConversationDeleted(id) && !await loadConversationStateReadOnly(id)) await writeCopy(source, part, id, await originOf(source, part, copy));
    return id;
  });
}

async function writeCopy(
  source: Readonly<SharedState>, part: readonly FlujoChatMessage[], conversationId: string, origin: Origin,
): Promise<void> {
  await deleteConversationLog(conversationId);
  const keptState = part.length > 0 && source.conversationId
    ? await withConversationLogEvents(source.conversationId, async events => stepStateUpTo(source, part, events))
    : stepStateUpTo(source, part, undefined);
  const now = Date.now();
  const copy: SharedState = {
    conversationId,
    ...origin,
    ...await setupForCopy(source, conversationId),
    ...(keptState.variables ? { variables: keptState.variables } : {}),
    ...(keptState.variableSources ? { variableSources: keptState.variableSources } : {}),
    ...(part.length > 0 && source.todos?.length ? { todos: structuredClone(source.todos) } : {}),
    ...(part.length > 0 && source.learnedTools?.length ? { learnedTools: structuredClone(source.learnedTools) } : {}),
    ...(part.length > 0 && source.toolNameMap ? { toolNameMap: structuredClone(source.toolNameMap) } : {}),
    trackingInfo: { executionId: `exec-${conversationId}-${now}`, startTime: now, nodeExecutionTracker: [] },
    messages: [],
    status: 'completed',
    source: 'chat',
    currentNodeId: part.findLast(message => message.processNodeId)?.processNodeId,
    lastUserMessageAt: part.findLast(message => message.role === 'user')?.timestamp,
    createdAt: now,
    updatedAt: now,
  };
  const rules = source.messages.filter(message => message.role === 'system');
  try {
    await logShownMessages(copy, part.map(message => message.notForAll ? { ...message, outOfContext: true } : message));
    if (keptState.variables) {
      await appendAsOne(copy, [{
        type: 'recovery:checkpoint',
        checkpoint: {
          id: `copy-${conversationId}`,
          phase: 'node:after',
          attempt: 1,
          safe: true,
          effectStatus: 'none',
          createdAt: now,
          remembers: {
            variables: keptState.variables,
            ...(keptState.variableSources ? { variableSources: keptState.variableSources } : {}),
          },
        },
      }]);
    }
    copy.messages = [...rules, ...shownMessages(copy).filter(isInModelContext)];
    copy.contextCheckpoints = await checkpointsForCopy(source, copy);
    await copyFolderOfChat(source.conversationId!, conversationId, source.nextSetup?.folder);
    if (part.length > 0 && source.conversationId) {
      for (const entry of await listRunResources(source.conversationId)) {
        if (entry.producedBy?.source !== 'capture') continue;
        if (keptState.capturedResourceUris && !keptState.capturedResourceUris.has(entry.uri)) continue;
        await copyRunResourceToConversation({
          uri: entry.uri,
          conversationId,
          name: entry.name,
          idempotencyKey: entry.uri,
          producedBy: entry.producedBy,
        });
      }
    }
    await persistConversationState(`conversations/${conversationId}` as StorageKey, copy);
  } catch (error) {
    await deleteConversationLog(conversationId);
    await deleteRunResources(conversationId).catch(() => undefined);
    throw error;
  }
}
