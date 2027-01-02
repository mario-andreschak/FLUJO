import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { CHANGE_TOPICS, type ChangeTopic } from '@/shared/types/changes';
import { StorageKey } from '@/shared/types/storage';
import { onStoredChange, type StoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace, workspaceCacheKey, WORKSPACE_METADATA_FILE } from '@/utils/workspace';

/**
 * Which part of a workspace changed last, and who wants to know. What is saved tells it by
 * itself; what only lives in memory, like a turn that just started, is told with `tellChange`.
 */
const TOPIC_OF_COLLECTION = new Map<string, ChangeTopic>([
  ['chat-goals', 'goals'],
  ['conversation-workflows', 'workflows'],
  ['meetings', 'meetings'],
  ['machine-changes', 'fleet'],
  ['ultrateams', 'teams'],
  [StorageKey.DASHBOARDS, 'dashboard'],
  [StorageKey.FLOWS, 'agents'],
  [StorageKey.MCP_SERVERS, 'servers'],
  [StorageKey.MODELS, 'models'],
  [StorageKey.PACKAGE_INSTALLS, 'packages'],
  [StorageKey.REFUSED_KEYS, 'models'],
  [StorageKey.A2A_AGENTS, 'models'],
  [StorageKey.PENDING_APPROVALS, 'automations'],
  [StorageKey.PLANNED_EXECUTIONS, 'automations'],
  [StorageKey.TOOL_PERMISSIONS, 'permissions'],
  [StorageKey.TICKETS, 'tickets'],
  [StorageKey.SHARED_VALUE_PLACES, 'values'],
  [StorageKey.GLOBAL_ENV_VARS, 'values'],
  [WORKSPACE_METADATA_FILE, 'projects'],
  ...Object.values(ENDURING_AGENT_COLLECTIONS).map((collection): [string, ChangeTopic] => [collection, 'personas']),
]);

/** `id` says which one changed and `collection` where it is saved, when that is known. */
type Follower = (topic: ChangeTopic, id?: string, collection?: string) => void;
interface Changes {
  startedAt: number;
  /** When each topic changed last, by workspace. */
  changedAt: Map<string, Map<ChangeTopic, number>>;
  followers: Map<string, Set<Follower>>;
  runningTitles: Map<string, string | undefined>;
}

// Next bundles this module more than once; all copies share one memory.
const shared = globalThis as typeof globalThis & { __flujoWorkspaceChanges?: Changes };

function changes(): Changes {
  if (shared.__flujoWorkspaceChanges) return shared.__flujoWorkspaceChanges;
  shared.__flujoWorkspaceChanges = { startedAt: Date.now(), changedAt: new Map(), followers: new Map(), runningTitles: new Map() };
  onStoredChange(tellStored);
  return shared.__flujoWorkspaceChanges;
}

function note(topic: ChangeTopic, workspace: string): void {
  const { changedAt } = changes();
  changedAt.set(workspace, (changedAt.get(workspace) ?? new Map<ChangeTopic, number>()).set(topic, Date.now()));
}

/** A running chat is saved after each step, which only counts as work as long as its title is the same. */
function tellStoredChat(chat: string, saved: { status?: string; title?: string } | undefined, workspace: string): void {
  const { runningTitles } = changes();
  const running = saved?.status === 'running';
  const same = running && runningTitles.has(chat) && runningTitles.get(chat) === saved.title;
  if (running) runningTitles.set(chat, saved.title);
  else runningTitles.delete(chat);
  if (same) note('chats', workspace);
  else tellChange('chats', workspace);
  tellChange('work', workspace);
}

function tellStored({ workspace, collection, id, value }: StoredChange): void {
  if (collection === 'conversations') {
    tellStoredChat(workspaceCacheKey(id ?? ''), value as { status?: string; title?: string } | undefined, workspace);
    return;
  }
  const topic = TOPIC_OF_COLLECTION.get(collection)
    ?? (/^(planned-execution|scheduler)-/.test(collection) ? 'automations' : undefined);
  if (topic) tellChange(topic, workspace, id, collection);
}

/** Tells everybody who follows the workspace that this part of it is different now. */
export function tellChange(topic: ChangeTopic, workspace = getCurrentWorkspace(), id?: string, collection?: string): void {
  note(topic, workspace);
  for (const follower of changes().followers.get(workspace) ?? []) follower(topic, id, collection);
}

/** For what all workspaces share. */
export function tellChangeEverywhere(topic: ChangeTopic): void {
  const { changedAt, followers } = changes();
  for (const workspace of new Set([...changedAt.keys(), ...followers.keys()])) tellChange(topic, workspace);
}

/** A map in memory that a page shows: it tells each change of its entries. */
export class ToldMap<Value> extends Map<string, Value> {
  constructor(private readonly topic: ChangeTopic) {
    super();
  }

  set(key: string, value: Value): this {
    const same = this.has(key) && this.get(key) === value;
    super.set(key, value);
    if (!same) tellChange(this.topic);
    return this;
  }

  delete(key: string): boolean {
    const deleted = super.delete(key);
    if (deleted) tellChange(this.topic);
    return deleted;
  }

  clear(): void {
    if (this.size > 0) tellChange(this.topic);
    super.clear();
  }
}

/** The same for a set. */
export class ToldSet extends Set<string> {
  constructor(private readonly topic: ChangeTopic) {
    super();
  }

  add(key: string): this {
    if (!this.has(key)) {
      super.add(key);
      tellChange(this.topic);
    }
    return this;
  }

  delete(key: string): boolean {
    const deleted = super.delete(key);
    if (deleted) tellChange(this.topic);
    return deleted;
  }
}

/** Calls `follower` with each part of the current workspace that changes, until the returned function is called. */
export function followWorkspaceChanges(follower: Follower): () => void {
  const { followers, changedAt } = changes();
  const workspace = getCurrentWorkspace();
  if (!changedAt.has(workspace)) changedAt.set(workspace, new Map());
  const all = followers.get(workspace) ?? new Set();
  followers.set(workspace, all.add(follower));
  return () => {
    all.delete(follower);
    if (all.size === 0 && followers.get(workspace) === all) followers.delete(workspace);
  };
}

/** For how long (ms) each part of the current workspace has certainly been the same. */
export function unchangedFor(): Record<ChangeTopic, number> {
  const { startedAt, changedAt } = changes();
  const last = changedAt.get(getCurrentWorkspace());
  const now = Date.now();
  return Object.fromEntries(CHANGE_TOPICS.map((topic) => [topic, now - (last?.get(topic) ?? startedAt)])) as Record<ChangeTopic, number>;
}
