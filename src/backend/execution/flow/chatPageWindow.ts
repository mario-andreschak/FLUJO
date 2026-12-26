import { watchMachineMatters } from '@/backend/services/fleet/askForMatters';
import { runningBuild } from '@/backend/services/newVersions/installation';
import { followMatters, type MatterViewer } from '@/backend/services/pendingInputs/matterNews';
import type { ChatPageStreamRequest, ChatPageWord, Positions } from '@/shared/types/chatPage';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { followChatList } from './chatListWindow';
import type { FollowedEvent } from './chatNews';
import { tellSetup } from './chatSetup/tellSetup';
import { serverLife } from './conversationIndex';
import { openChats } from './conversationList';
import { currentSequence, warmConversationSequence } from './conversationLog';
import { displayedMessage } from './shownMessages';
import { snapshotEventPayload } from './engine/eventPayload';
import { executionEventBus } from './engine/ExecutionEventBus';
import { EXECUTION_STREAM_LIMITS, type ExecutionStreamSession } from './engine/executionStream';

const PING_EVERY_MS = 15_000;

/** One thing a window follows: the list, the open matters or the opened chat. */
export interface WindowPart {
  /** Everything up to this number was said, or the window has it already. */
  readonly position: number;
  /** Says what the window missed and from then on every change. */
  begin(): void;
}

const say = (session: ExecutionStreamSession, word: ChatPageWord) => session.sendNamed(word.type, word.data);

interface Followed<News> {
  position: number;
  missed: News[];
  watch(tell: (news: News) => void): () => void;
  numberOf(news: News): number;
  wordOf(news: News, from: number): ChatPageWord;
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

function wordOf(event: FollowedEvent, from: number): ChatPageWord {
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
  const chats = await openChats(true);
  session.onCleanup(followWorkspaceChanges((topic, agent) => {
    if (topic === 'agents' && (agent === undefined || agent === chats.get(chat)?.flowId)) void tellSetup(chat);
  }));
  await warmConversationSequence(chat);
  const now = currentSequence(chat);
  const missed = missedIn(chat, asked, now);
  return partOf(session, {
    position: missed ? asked! : now,
    missed: missed ?? [],
    watch: tell => executionEventBus.follow(chat, tell),
    numberOf: event => event.seq,
    wordOf,
  });
}

/** Everything one window of the chat page follows, on one stream. Its words are described in `src/shared/types/chatPage.ts`. */
export async function followChatPage(
  { viewer, list, matters, chat, from }: ChatPageStreamRequest & { viewer: MatterViewer },
  session: ExecutionStreamSession,
): Promise<void> {
  const parts: Partial<Record<keyof Positions, WindowPart>> = {
    list: await followChatList({ personas: viewer.personas, list, chat }, session),
    matters: await followOpenMatters(viewer, matters, session),
    ...(chat === undefined ? {} : { chat: await followChat(chat, from, session) }),
  };
  const positions = (): Positions => Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, part.position]));
  say(session, { type: 'hello', data: { life: serverLife, build: runningBuild(), pingEvery: PING_EVERY_MS, now: Date.now(), from: positions() } });
  Object.values(parts).forEach(part => part.begin());
  const ping = () => say(session, { type: 'ping', data: { now: Date.now(), from: positions() } });
  ping();
  const pings = setInterval(ping, PING_EVERY_MS);
  session.onCleanup(() => clearInterval(pings));
}
