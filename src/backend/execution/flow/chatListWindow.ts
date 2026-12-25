import { AsyncResource } from 'node:async_hooks';
import { isInChatList, type ChatPageWord, type ConversationListItem } from '@/shared/types/chatPage';
import { conversationsChangedSince, serverLife, watchConversationIndex } from './conversationIndex';
import { deletedRowMaker, openChats, rootOf, rowMaker } from './conversationList';
import { loadConversationMarks } from './conversationMarks';
import { runningBuild } from '@/backend/services/newVersions/installation';
import { EXECUTION_STREAM_LIMITS, type ExecutionStreamSession } from './engine/executionStream';

type ListWord = Extract<ChatPageWord, { type: 'list' }>;
const TOGETHER_MS = 100;
const PING_EVERY_MS = 15_000;

/**
 * Follows the chat list for one window: first what changed since its copy, then every change, a few at a time. Only the
 * changed chats are made into rows. `chat`: the opened chat. Its family is told too: the chat itself when it is a
 * helper, and all helpers below the same chat, because a window that shows one of them hears of its work only here.
 */
export async function followChatList(
  window: { personas: boolean; list?: number; chat?: string },
  session: ExecutionStreamSession,
): Promise<void> {
  const chats = await openChats(window.personas);
  const marksAtStart = await loadConversationMarks();
  const waiting = new Set<string>();
  const listed = new Set<string>();
  for (const id of chats.ids()) {
    if (rootOf(chats, id) === id && marksAtStart.marks[id]?.archivedAt === undefined) listed.add(id);
  }
  let version = chats.version;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let telling = true;
  const say = (word: ChatPageWord) => session.sendNamed(word.type, word.data);

  const nextWord = async (): Promise<ListWord> => {
    const ids = new Set<string>();
    let marks = marksAtStart;
    let trash: Awaited<ReturnType<typeof deletedRowMaker>> | undefined;
    do {
      const added = [...waiting];
      waiting.clear();
      added.forEach(id => ids.add(id));
      await chats.learn(added);
      marks = await loadConversationMarks();
      if ([...ids].some(id => !chats.get(id))) trash = await deletedRowMaker(window.personas);
    } while (waiting.size > 0);

    const rowOf = rowMaker(chats, marks);
    const family = window.chat && rootOf(chats, window.chat);
    const rows = new Map<string, ConversationListItem>();
    const removed: string[] = [];
    for (const id of ids) {
      const root = rootOf(chats, id);
      if (root !== undefined) {
        if (!rows.has(root)) rows.set(root, rowOf(root));
        const wasListed = root !== id && listed.has(id);
        if (wasListed || (root !== id && root === family)) rows.set(id, rowOf(id));
      } else if (!chats.isHidden(id) && !trash?.chats.isHidden(id)) {
        listed.delete(id);
        const trashed = trash && rootOf(trash.chats, id);
        if (!trash || trashed === undefined) removed.push(id);
        else if (trashed === id) rows.set(id, trash.rowOf(id));
      }
    }
    for (const row of rows.values()) {
      if (isInChatList(row, {})) listed.add(row.id);
      else listed.delete(row.id);
    }
    const from = version;
    version = chats.version;
    return { type: 'list', data: { from, version, rows: [...rows.values()], removed, total: listed.size } };
  };

  const tellSoon = () => {
    if (!telling && !session.closed) timer ??= setTimeout(tell, TOGETHER_MS);
  };
  // The change comes from somebody else's request. The rows are still made for the person of this window.
  const tell = AsyncResource.bind(async () => {
    timer = undefined;
    telling = true;
    try {
      say(await nextWord());
    } catch {
      session.reset('replay-gap');
    }
    telling = false;
    if (waiting.size > 0) tellSoon();
  });

  session.onCleanup(watchConversationIndex(id => {
    waiting.add(id);
    tellSoon();
  }));
  session.onCleanup(() => clearTimeout(timer));

  const missed = window.list === undefined ? undefined : conversationsChangedSince(window.list);
  let first: ListWord | undefined;
  if (missed?.length) {
    version = window.list!;
    missed.forEach(id => waiting.add(id));
    first = await nextWord();
    if (Buffer.byteLength(JSON.stringify(first)) > EXECUTION_STREAM_LIMITS.maxQueueBytes / 2) first = undefined;
  }
  say({ type: 'hello', data: { life: serverLife, build: runningBuild(), pingEvery: PING_EVERY_MS, from: { list: first?.data.from ?? version } } });
  if (first) say(first);
  const pings = setInterval(() => say({ type: 'ping', data: { from: { list: version } } }), PING_EVERY_MS);
  session.onCleanup(() => clearInterval(pings));
  telling = false;
  if (waiting.size > 0) tellSoon();
}
