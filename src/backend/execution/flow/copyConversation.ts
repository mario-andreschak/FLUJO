import { randomUUID } from 'node:crypto';
import { personOf } from '@/backend/services/accounts/person';
import { copyFolderOfChat } from '@/backend/services/projects/chatFolder';
import { buildRunResourceUri, deleteRunResources, parseRunResourceUri, takeRunResourcesAlong } from '@/backend/services/runResources';
import type { FlujoChatMessage, LazyToolCallPayloads, LazyToolPayloadRef } from '@/shared/types/chat';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { StorageKey } from '@/shared/types/storage';
import { withoutWayBack } from '@/shared/utils/changedFilesInTalk';
import { DEFAULT_CONVERSATION_TITLE } from '@/utils/shared/conversationTitle';
import { isConversationDeleted } from './cancellation';
import { checkpointsForCopy } from './context/checkpointsForCopy';
import { knownConversationSummaries } from './conversationIndex';
import { setupForCopy } from './chatSetup/setupOfChat';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { restoreConversationFile } from './conversationFiles';
import { appendAsOne, deleteConversationLog } from './conversationLog';
import { bringToRest } from './interruptedRun';
import { loadConversationStateReadOnly } from './loadConversationState';
import { persistConversationState } from './persistConversationState';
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

const MEDIA_PART_TYPES = new Set([
  'image_url', 'input_image', 'audio_url', 'input_audio', 'video_url', 'input_video', 'file', 'input_file',
]);
const CONTENT_URL = /^\/v1\/chat\/conversations\/([^/?#]+)\/resources\/([^/?#]+)\/content([?#][\s\S]*)?$/;

function uriForCopy(uri: string, conversationId: string, known: ReadonlySet<string>): string {
  const parsed = parseRunResourceUri(uri);
  return parsed && parsed.conversationId !== conversationId && known.has(parsed.id)
    ? buildRunResourceUri(conversationId, parsed.id)
    : uri;
}

function urlForCopy(url: string, conversationId: string, known: ReadonlySet<string>): string {
  const asUri = uriForCopy(url, conversationId, known);
  if (asUri !== url) return asUri;
  const match = CONTENT_URL.exec(url);
  if (!match) return url;
  try {
    const chat = decodeURIComponent(match[1]);
    const id = decodeURIComponent(match[2]);
    if (chat !== conversationId && known.has(id)) {
      return `/v1/chat/conversations/${encodeURIComponent(conversationId)}/resources/${encodeURIComponent(id)}/content${match[3] ?? ''}`;
    }
  } catch {
    return url;
  }
  return url;
}

function contentPartForCopy<T>(part: T, conversationId: string, known: ReadonlySet<string>): T {
  if (!part || typeof part !== 'object') return part;
  const record = part as Record<string, unknown>;
  if (typeof record.type !== 'string' || !MEDIA_PART_TYPES.has(record.type)) return part;
  let next: Record<string, unknown> | undefined;
  const set = (key: string, value: unknown) => {
    if (value === record[key]) return;
    next ??= { ...record };
    next[key] = value;
  };
  for (const key of ['image_url', 'audio_url', 'video_url', 'file'] as const) {
    const nested = record[key];
    if (typeof nested === 'string') {
      set(key, urlForCopy(nested, conversationId, known));
    } else if (nested && typeof nested === 'object') {
      const obj = nested as Record<string, unknown>;
      let nextNested: Record<string, unknown> | undefined;
      for (const field of ['url', 'file_data', 'file_url'] as const) {
        const value = obj[field];
        if (typeof value === 'string') {
          const updated = urlForCopy(value, conversationId, known);
          if (updated !== value) {
            nextNested ??= { ...obj };
            nextNested[field] = updated;
          }
        }
      }
      if (nextNested) set(key, nextNested);
    }
  }
  for (const field of ['url', 'file_data', 'file_url'] as const) {
    const value = record[field];
    if (typeof value === 'string') set(field, urlForCopy(value, conversationId, known));
  }
  return (next ?? part) as T;
}

function mediaForCopy(part: ModelMediaPart, conversationId: string, known: ReadonlySet<string>): ModelMediaPart {
  const resourceUri = part.resourceUri ? uriForCopy(part.resourceUri, conversationId, known) : undefined;
  const url = part.url ? urlForCopy(part.url, conversationId, known) : undefined;
  if (resourceUri === part.resourceUri && url === part.url && part.localPath === undefined) return part;
  const { localPath: _localPath, ...rest } = part;
  return {
    ...rest,
    ...(resourceUri !== undefined ? { resourceUri } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

function payloadRefForCopy(ref: LazyToolPayloadRef, conversationId: string, known: ReadonlySet<string>): LazyToolPayloadRef {
  const uri = uriForCopy(ref.uri, conversationId, known);
  const href = urlForCopy(ref.href, conversationId, known);
  return uri === ref.uri && href === ref.href ? ref : { ...ref, uri, href };
}

function toolPayloadsForCopy(
  toolPayloads: NonNullable<FlujoChatMessage['toolPayloads']>,
  conversationId: string,
  known: ReadonlySet<string>,
): NonNullable<FlujoChatMessage['toolPayloads']> {
  let changed = false;
  const next: Record<string, LazyToolCallPayloads> = {};
  for (const [callId, payloads] of Object.entries(toolPayloads)) {
    const args = payloads.arguments ? payloadRefForCopy(payloads.arguments, conversationId, known) : undefined;
    const result = payloads.result ? payloadRefForCopy(payloads.result, conversationId, known) : undefined;
    if (args !== payloads.arguments || result !== payloads.result) {
      changed = true;
      next[callId] = {
        ...payloads,
        ...(args ? { arguments: args } : {}),
        ...(result ? { result } : {}),
      };
    } else {
      next[callId] = payloads;
    }
  }
  return changed ? next : toolPayloads;
}

function messageForCopy(message: FlujoChatMessage, conversationId: string, known: ReadonlySet<string>): FlujoChatMessage {
  let content = message.content;
  if (known.size > 0 && Array.isArray(message.content)) {
    let contentChanged = false;
    const parts = message.content.map(part => {
      const updated = contentPartForCopy(part, conversationId, known);
      if (updated !== part) contentChanged = true;
      return updated;
    });
    if (contentChanged) content = parts as typeof message.content;
  }
  let media = message.media;
  if (message.media) {
    let mediaChanged = false;
    const parts = message.media.map(part => {
      const updated = mediaForCopy(part, conversationId, known);
      if (updated !== part) mediaChanged = true;
      return updated;
    });
    if (mediaChanged) media = parts;
  }
  const toolPayloads = known.size > 0 && message.toolPayloads
    ? toolPayloadsForCopy(message.toolPayloads, conversationId, known)
    : message.toolPayloads;
  if (content === message.content && media === message.media && toolPayloads === message.toolPayloads) {
    return message;
  }
  return {
    ...message,
    content,
    ...(media ? { media } : {}),
    ...(toolPayloads ? { toolPayloads } : {}),
  } as FlujoChatMessage;
}

async function writeCopy(
  source: Readonly<SharedState>, part: readonly FlujoChatMessage[], conversationId: string, origin: Origin,
): Promise<void> {
  await deleteConversationLog(conversationId);
  const now = Date.now();
  const copy: SharedState = {
    conversationId,
    ...origin,
    ...await setupForCopy(source, conversationId),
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
    const known = await takeRunResourcesAlong(source.conversationId!, conversationId);
    const messages = part.map(message => {
      const owned = messageForCopy(message, conversationId, known);
      return owned.notForAll ? ({ ...owned, outOfContext: true } as FlujoChatMessage) : owned;
    });
    await logShownMessages(copy, messages);
    copy.messages = [...rules, ...shownMessages(copy).filter(isInModelContext)];
    copy.contextCheckpoints = await checkpointsForCopy(source, copy);
    await copyFolderOfChat(source.conversationId!, conversationId, source.nextSetup?.folder);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, copy);
  } catch (error) {
    await deleteConversationLog(conversationId);
    await deleteRunResources(conversationId).catch(() => undefined);
    throw error;
  }
}
