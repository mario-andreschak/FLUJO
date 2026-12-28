import { randomUUID } from 'node:crypto';
import { personOf } from '@/backend/services/accounts/person';
import { copyFolderOfChat } from '@/backend/services/projects/chatFolder';
import { buildRunResourceUri, copyRunResourceToConversation, parseRunResourceUri } from '@/backend/services/runResources';
import type { FlujoChatMessage } from '@/shared/types/chat';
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

const RUN_URI = /flujo:\/\/run\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})/g;
const RESOURCE_URL = /\/v1\/chat\/conversations\/([^/?#\s"']+)\/resources\/([A-Za-z0-9_-]{1,64})\/content/g;

const resourceUrl = (conversationId: string, id: string) =>
  `/v1/chat/conversations/${encodeURIComponent(conversationId)}/resources/${encodeURIComponent(id)}/content`;

function scanContentPart(part: unknown, scanText: (text: string) => void): void {
  if (!part || typeof part !== 'object') return;
  const record = part as Record<string, unknown>;
  if (typeof record.text === 'string') scanText(record.text);
  for (const key of ['image_url', 'audio_url', 'video_url', 'file'] as const) {
    const nested = record[key];
    if (nested && typeof nested === 'object') {
      for (const field of ['url', 'file_data', 'file_url'] as const) {
        const value = (nested as Record<string, unknown>)[field];
        if (typeof value === 'string') scanText(value);
      }
    }
  }
  for (const field of ['url', 'file_data', 'file_url'] as const) {
    const value = record[field];
    if (typeof value === 'string') scanText(value);
  }
}

function rewriteContentPart<T>(part: T, rewrite: (text: string) => string): T {
  if (!part || typeof part !== 'object') return part;
  const record = part as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  const set = (key: string, value: unknown) => {
    if (value === record[key]) return;
    next ??= { ...record };
    next[key] = value;
  };
  if (typeof record.text === 'string') set('text', rewrite(record.text));
  for (const key of ['image_url', 'audio_url', 'video_url', 'file'] as const) {
    const nested = record[key];
    if (nested && typeof nested === 'object') {
      const obj = nested as Record<string, unknown>;
      let nextNested: Record<string, unknown> | undefined;
      for (const field of ['url', 'file_data', 'file_url'] as const) {
        const value = obj[field];
        if (typeof value === 'string') {
          const updated = rewrite(value);
          if (updated !== value) { nextNested ??= { ...obj }; nextNested[field] = updated; }
        }
      }
      if (nextNested) set(key, nextNested);
    }
  }
  for (const field of ['url', 'file_data', 'file_url'] as const) {
    const value = record[field];
    if (typeof value === 'string') set(field, rewrite(value));
  }
  return (next ?? part) as T;
}

function collectResourceUris(
  messages: readonly FlujoChatMessage[],
  checkpoints: SharedState['contextCheckpoints'],
  destination: string,
): string[] {
  const found = new Set<string>();
  const add = (uri: string | undefined) => {
    const parsed = uri && parseRunResourceUri(uri);
    if (parsed && parsed.conversationId !== destination) found.add(uri);
  };
  const scanText = (text: string) => {
    for (const match of text.matchAll(RUN_URI)) add(match[0]);
    for (const match of text.matchAll(RESOURCE_URL)) {
      try { add(buildRunResourceUri(decodeURIComponent(match[1]), match[2])); } catch { /* ignore malformed encoding */ }
    }
  };
  for (const message of messages) {
    if (typeof message.content === 'string') scanText(message.content);
    else if (Array.isArray(message.content)) {
      for (const part of message.content) scanContentPart(part, scanText);
    }
    for (const call of message.tool_calls ?? []) scanText(call.function.arguments);
    for (const part of message.media ?? []) {
      add(part.resourceUri);
      if (part.url) scanText(part.url);
    }
  }
  for (const cp of Object.values(checkpoints ?? {})) {
    scanText(cp.summary);
    for (const rule of cp.rules) scanText(rule.text);
    for (const turn of cp.turns) scanText(turn);
    if (cp.open) {
      scanText(cp.open.request);
      for (const receipt of cp.open.receipts) scanText(receipt);
    }
  }
  return [...found];
}

function rewriteText(text: string, rewrites: ReadonlyMap<string, { uri: string; url: string }>): string {
  const withUris = text.replace(RUN_URI, match => rewrites.get(match)?.uri ?? match);
  return withUris.replace(RESOURCE_URL, (match, chat: string, id: string) => {
    try { return rewrites.get(buildRunResourceUri(decodeURIComponent(chat), id))?.url ?? match; } catch { return match; }
  });
}

function rewriteMedia(part: ModelMediaPart, rewrites: ReadonlyMap<string, { uri: string; url: string }>): ModelMediaPart {
  const url = part.url ? rewriteText(part.url, rewrites) : undefined;
  const nextUri = part.resourceUri ? rewrites.get(part.resourceUri)?.uri : undefined;
  if (!nextUri && url === part.url) return part;
  const { localPath: _stale, ...rest } = part;
  return {
    ...rest,
    ...(part.resourceUri ? { resourceUri: nextUri ?? part.resourceUri } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

function rewriteCheckpoints(
  checkpoints: SharedState['contextCheckpoints'],
  rewrite: (text: string) => string,
): SharedState['contextCheckpoints'] {
  if (!checkpoints) return undefined;
  return Object.fromEntries(Object.entries(checkpoints).map(([scope, cp]) => [scope, {
    ...cp,
    summary: rewrite(cp.summary),
    rules: cp.rules.map(rule => ({ ...rule, text: rewrite(rule.text) })),
    turns: cp.turns.map(rewrite),
    ...(cp.open ? { open: { ...cp.open, request: rewrite(cp.open.request), receipts: cp.open.receipts.map(rewrite) } } : {}),
  }]));
}

/** Files and stored texts referenced in the copied talk get their own copies under the new chat. */
async function withOwnFiles(
  conversationId: string,
  messages: readonly FlujoChatMessage[],
  checkpoints: SharedState['contextCheckpoints'],
): Promise<{ messages: FlujoChatMessage[]; rewrite?: (text: string) => string }> {
  const uris = collectResourceUris(messages, checkpoints, conversationId);
  if (uris.length === 0) return { messages: [...messages] };
  const rewrites = new Map<string, { uri: string; url: string }>();
  for (const uri of uris) {
    const copied = await copyRunResourceToConversation({ uri, conversationId, idempotencyKey: uri }).catch(() => null);
    if (copied && !('skipped' in copied)) rewrites.set(uri, { uri: copied.uri, url: resourceUrl(copied.conversationId, copied.id) });
  }
  if (rewrites.size === 0) return { messages: [...messages] };
  const rewrite = (text: string) => rewriteText(text, rewrites);
  return {
    rewrite,
    messages: messages.map(message => {
      const content = typeof message.content === 'string'
        ? rewrite(message.content)
        : Array.isArray(message.content)
          ? message.content.map(part => rewriteContentPart(part, rewrite))
          : message.content;
      const toolCalls = message.tool_calls?.map(call => {
        const updated = rewrite(call.function.arguments);
        return updated === call.function.arguments ? call : { ...call, function: { ...call.function, arguments: updated } };
      });
      const media = message.media?.map(part => rewriteMedia(part, rewrites));
      return {
        ...message,
        content,
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
        ...(media ? { media } : {}),
      } as FlujoChatMessage;
    }),
  };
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
    const { messages: owned, rewrite } = await withOwnFiles(conversationId, part, source.contextCheckpoints);
    await logShownMessages(copy, owned.map(message => message.notForAll ? { ...message, outOfContext: true } : message));
    copy.messages = [...rules, ...shownMessages(copy).filter(isInModelContext)];
    const checkpoints = await checkpointsForCopy(source, copy);
    copy.contextCheckpoints = rewrite ? rewriteCheckpoints(checkpoints, rewrite) : checkpoints;
    await copyFolderOfChat(source.conversationId!, conversationId, source.nextSetup?.folder);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, copy);
  } catch (error) {
    await deleteConversationLog(conversationId);
    throw error;
  }
}
