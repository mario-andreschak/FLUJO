import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { ExecutionStreamSession } from '@/backend/execution/flow/engine/executionStream';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { CHANGE_TOPICS, type ChangedWord, type ChangeHello, type ChangeTopic } from '@/shared/types/changes';
import { StorageKey } from '@/shared/types/storage';
import { onStoredChange, type StoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace, WORKSPACE_METADATA_FILE } from '@/utils/workspace';

/** Changes this close together reach a window as one word. */
const GATHER_MS = 250;
const PING_EVERY_MS = 15_000;

const TOPIC_OF_COLLECTION = new Map<string, ChangeTopic>([
  ['chat-goals', 'goals'],
  ['conversation-workflows', 'workflows'],
  ['ultrateams', 'teams'],
  [StorageKey.FLOWS, 'agents'],
  [StorageKey.PENDING_APPROVALS, 'automations'],
  [StorageKey.PLANNED_EXECUTIONS, 'automations'],
  [StorageKey.SCHEDULER_STARTS, 'automations'],
  [WORKSPACE_METADATA_FILE, 'projects'],
  ...Object.values(ENDURING_AGENT_COLLECTIONS).map((collection): [string, ChangeTopic] => [collection, 'personas']),
]);

/** The events of a run that change how its chat looks in a list. */
const CHAT_LIST_EVENTS = new Set(['run:start', 'run:paused', 'run:awaiting_approval', 'run:done', 'recovery:transition', 'recovery:retry']);

type Follower = (topic: ChangeTopic) => void;
interface Feed {
  startedAt: number;
  /** When each topic changed last, by workspace. */
  changedAt: Map<string, Map<ChangeTopic, number>>;
  followers: Map<string, Set<Follower>>;
}

const shared = globalThis as typeof globalThis & { __flujoChangeFeed?: Feed };

function feed(): Feed {
  if (shared.__flujoChangeFeed) return shared.__flujoChangeFeed;
  const created: Feed = { startedAt: Date.now(), changedAt: new Map(), followers: new Map() };
  shared.__flujoChangeFeed = created;
  onStoredChange(noteStoredChange);
  return created;
}

function note(topic: ChangeTopic, workspace: string): void {
  const { changedAt } = feed();
  const topics = changedAt.get(workspace) ?? new Map<ChangeTopic, number>();
  changedAt.set(workspace, topics.set(topic, Date.now()));
}

/** Tells every open window of the workspace that this part of it is different now. */
export function tellChange(topic: ChangeTopic, workspace = getCurrentWorkspace()): void {
  note(topic, workspace);
  for (const follower of feed().followers.get(workspace) ?? []) follower(topic);
}

function noteStoredChange({ workspace, collection, value }: StoredChange): void {
  if (collection === 'conversations') {
    // A running chat is saved after each step; its start and its end are told by its events.
    if ((value as { status?: string } | undefined)?.status === 'running') note('chats', workspace);
    else tellChange('chats', workspace);
    return;
  }
  const topic = TOPIC_OF_COLLECTION.get(collection)
    ?? (collection.startsWith('planned-execution-') ? 'automations' : undefined);
  if (topic) tellChange(topic, workspace);
}

/** One window's stream of changes. The caller has checked `executionEventBus.ensureGlobalProjection()`. */
export function followChanges(session: ExecutionStreamSession): void {
  const { startedAt, changedAt, followers } = feed();
  const workspace = getCurrentWorkspace();
  const pending = new Set<ChangeTopic>();
  let gathering: ReturnType<typeof setTimeout> | undefined;
  const follower: Follower = (topic) => {
    pending.add(topic);
    gathering ??= setTimeout(() => {
      gathering = undefined;
      const word: ChangedWord = { topics: [...pending] };
      pending.clear();
      session.sendNamed('changed', word);
    }, GATHER_MS);
  };
  const windows = followers.get(workspace) ?? new Set();
  followers.set(workspace, windows.add(follower));
  const stopEvents = executionEventBus.subscribeGlobal(({ event }) => {
    if (CHAT_LIST_EVENTS.has(event.type)) follower('chats');
  });
  const ping = setInterval(() => session.sendNamed('ping', {}), PING_EVERY_MS);
  session.onCleanup(() => {
    clearTimeout(gathering);
    clearInterval(ping);
    stopEvents();
    windows.delete(follower);
    if (windows.size === 0) followers.delete(workspace);
  });
  const now = Date.now();
  const last = changedAt.get(workspace);
  const hello: ChangeHello = {
    pingEvery: PING_EVERY_MS,
    sameFor: Object.fromEntries(CHANGE_TOPICS.map((topic) => [topic, now - (last?.get(topic) ?? startedAt)])) as Record<ChangeTopic, number>,
  };
  session.sendNamed('hello', hello);
}
