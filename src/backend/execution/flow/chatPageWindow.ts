import { watchMachineMatters } from '@/backend/services/fleet/askForMatters';
import { pageBuild } from '@/backend/services/newVersions/installation';
import { followMatters, type MatterViewer } from '@/backend/services/pendingInputs/matterNews';
import type { ChatPageWord, LeftOut, Positions, SharedPageWord, SharedPositions } from '@/shared/types/chatPage';
import { followChatList } from './chatListWindow';
import type { FollowedEvent } from './chatNews';
import { serverLife } from './conversationIndex';
import { currentSequence, warmConversationSequence } from './conversationLog';
import { watchSetup } from './chatSetup/tellSetup';
import { displayedMessage } from './shownMessages';
import { snapshotEventPayload } from './engine/eventPayload';
import { executionEventBus } from './engine/ExecutionEventBus';
import { EXECUTION_STREAM_LIMITS, type ExecutionStreamSession } from './engine/executionStream';

/** One thing a window follows: the list, the open matters or the opened chat. */
export interface WindowPart {
  /** Everything up to this number was said, or the window has it already. */
  readonly position: number;
  /** Says what the window missed and from then on every change. */
  begin(): void;
}

const say = (session: ExecutionStreamSession, word: SharedPageWord) => session.sendNamed(word.type, word.data);

interface Followed<News> {
  position: number;
  missed: News[];
  watch(tell: (news: News) => void): () => void;
  numberOf(news: News): number;
  wordOf(news: News, from: number): Exclude<ChatPageWord, { data: { from: Positions } }>;
}

/** What happens between the reading of the position and the first word waits until `begin`. */
function partOf<News>(session: ExecutionStreamSession, { position, missed, watch, numberOf, wordOf }: Followed<News>): WindowPart {
  const waiting = [...missed];
  let begun = false;
  const tell = (news: News) => {
    if (!begun) {
      waiting.push(news);
    } else if (numberOf(news) > position) {
      say(session, wordOf(news, position));
      position = numberOf(news);
    }
  };
  session.onCleanup(watch(tell));
  return {
    get position() { return position; },
    begin() {
      begun = true;
      waiting.forEach(tell);
    },
  };
}

async function followOpenMatters(viewer: MatterViewer, asked: number | undefined, session: ExecutionStreamSession): Promise<WindowPart> {
  if (viewer.machines) session.onCleanup(watchMachineMatters());
  const matters = await followMatters(viewer);
  const missed = asked === undefined ? undefined : matters.since(asked);
  return partOf(session, {
    position: missed ? missed.from : matters.version,
    missed: missed ? [missed] : [],
    watch: matters.watch,
    numberOf: word => word.version,
    wordOf: (word, from) => ({ type: 'matters', data: { ...word, from } }),
  });
}

function wordOf(event: FollowedEvent, from: number): ReturnType<Followed<FollowedEvent>['wordOf']> {
  const { conversationId: chat, seq } = event;
  if (event.type === 'outbox') return { type: 'outbox', data: { chat, from, seq, entries: event.entries } };
  if (event.type === 'setup') return { type: 'setup', data: { chat, from, seq, setup: event.setup } };
  return event.type === 'rewrite' || !snapshotEventPayload(event)
    ? { type: 'chat-reset', data: { chat, from, seq } }
    : { type: 'chat', data: { from, event: event.type === 'message' ? { ...event, message: displayedMessage(event.message) } : event } };
}

function missedIn(chat: string, asked: number | undefined, now: number): FollowedEvent[] | undefined {
  if (asked === undefined || asked > now) return undefined;
  const missed = asked === now ? [] : executionEventBus.followedSince(chat, asked);
  const tooMuch = missed && Buffer.byteLength(JSON.stringify(missed)) > EXECUTION_STREAM_LIMITS.maxQueueBytes / 2;
  return tooMuch ? undefined : missed;
}

async function followChat(chat: string, asked: number | undefined, session: ExecutionStreamSession): Promise<WindowPart> {
  await warmConversationSequence(chat);
  const now = currentSequence(chat);
  const missed = missedIn(chat, asked, now);
  session.onCleanup(watchSetup(chat));
  return partOf(session, {
    position: missed ? asked! : now,
    missed: missed ?? [],
    watch: tell => executionEventBus.follow(chat, tell),
    numberOf: event => event.seq,
    wordOf,
  });
}

/** What the windows on one stream show: how far their copies of the list and the open matters are, and their chats. */
export interface FollowedPage {
  viewer: MatterViewer;
  list?: number;
  matters?: number;
  chats: ReadonlyArray<{ id: string; from?: number }>;
}

/**
 * Everything the windows on one stream follow, or without `page` only the signs of life. The words are described in
 * `src/shared/types/chatPage.ts`.
 */
export async function followPages(page: FollowedPage | undefined, { pingEvery, leftOut }: { pingEvery: number; leftOut: LeftOut[] }, session: ExecutionStreamSession): Promise<void> {
  const parts: Partial<Record<'list' | 'matters', WindowPart>> = page ? {
    list: await followChatList({ personas: page.viewer.personas, list: page.list, chats: page.chats.map(({ id }) => id) }, session),
    matters: await followOpenMatters(page.viewer, page.matters, session),
  } : {};
  const chats = new Map<string, WindowPart>();
  for (const { id, from } of page?.chats ?? []) chats.set(id, await followChat(id, from, session));
  const positions = (): SharedPositions => ({
    list: parts.list?.position, matters: parts.matters?.position,
    chats: Object.fromEntries([...chats].map(([id, part]) => [id, part.position])),
  });
  say(session, { type: 'hello', data: { life: serverLife, build: pageBuild(), pingEvery, now: Date.now(), from: positions(), ...(leftOut.length ? { leftOut } : {}) } });
  for (const part of [...Object.values(parts), ...chats.values()]) part.begin();
  const ping = () => say(session, { type: 'ping', data: { now: Date.now(), from: positions() } });
  ping();
  const pings = setInterval(ping, pingEvery);
  session.onCleanup(() => clearInterval(pings));
}
