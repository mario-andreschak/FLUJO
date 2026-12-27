import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { isTurnFile } from '@/backend/execution/flow/modelTurnFrames';
import { archivedTexts } from '@/backend/execution/flow/modelTurnStore';
import { workflowRunIndex } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { listRemoteTaskRecords } from '@/backend/services/mcp/remoteTaskStore';
import { listTasks } from '@/backend/services/subflowTasks';
import { isNotThere, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { storedFiles, type StoredFile } from './files';

/** What is left of a chat that is gone, when nothing else in the workspace mentions that chat. */
export interface Leftover {
  conversationId: string;
  bytes: number;
  lastUsedAt: number;
}

/** Newer than this it may belong to work that is only just being written down. */
export const SETTLED_AFTER_MS = 24 * 60 * 60 * 1_000;

/** Numbers about past work name every chat for ever, saved lists repeat what the records say, and programs name no chat. */
const NOT_READ = /^(backups|browser-profile(?:\/|$)|mcp-servers|recordings(?:\/|$)|snapshots|packages|screenshots|userdata\/mcp-runtime|db\/(statistics|search(?:\/|$)|indexes\/|codex-|claude-|antigravity-|native-))/;

/** Only a chat with such an id can be told apart in any text around it; what belongs to another id is kept. */
const CHAT_ID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g;
const CHAT_ID_LENGTH = 36;

function idsIn(text: string, wanted: ReadonlySet<string>, found: Set<string>): void {
  for (const [id] of text.matchAll(CHAT_ID)) if (wanted.has(id)) found.add(id);
}

const ARCHIVED_REQUESTS = /^db\/model-turns\/[^/]+\/[^/]+$/;

async function idsInArchivedTurns(file: string, wanted: ReadonlySet<string>): Promise<Set<string>> {
  const found = new Set<string>();
  for await (const text of archivedTexts(file)) idsIn(text, wanted, found);
  return found;
}

async function idsInFile({ name, file }: StoredFile, wanted: ReadonlySet<string>): Promise<Set<string>> {
  if (isTurnFile(path.basename(file))) return idsInArchivedTurns(file, wanted);
  const found = new Set<string>();
  const source = createReadStream(file);
  const text = file.endsWith('.gz') ? source.pipe(createGunzip()) : source;
  source.on('error', (error) => text.destroy(error));
  let rest = '';
  try {
    for await (const chunk of text) {
      const read = rest + (chunk as Buffer).toString('latin1');
      idsIn(read, wanted, found);
      rest = read.slice(-CHAT_ID_LENGTH);
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // Gone by now, or a damaged gzip file nobody can read any further. Any other file may still name a chat.
    if (code === 'ENOENT' && ARCHIVED_REQUESTS.test(name)) return idsInArchivedTurns(file, wanted);
    if (code !== 'ENOENT' && !code?.startsWith('Z_')) throw error;
  } finally {
    source.destroy();
  }
  return found;
}

/** Which chat the small records beside a chat belong to, by their path below the workspace. */
async function recordOwners(): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  for (const task of await listTasks()) owners.set(`db/subflow-tasks/${task.taskId}.json`, task.originConversationId);
  for (const [runId, run] of await workflowRunIndex.checked()) owners.set(`db/conversation-workflows/${runId}.json`, run.conversationId);
  for (const task of await listRemoteTaskRecords()) {
    if (task.ownership?.conversationId) owners.set(`db/mcp-remote-tasks/${task.recordId}.json`, task.ownership.conversationId);
  }
  return owners;
}

/** Throws when any place that may mention a chat cannot be read: then nothing is known to be left over. */
export async function findLeftovers(now = Date.now()): Promise<Leftover[]> {
  const root = getWorkspaceDataDir();
  const owners = await recordOwners();
  const ownerOf = (name: string) => /^db\/(?:run-resources|subflow-tasks-finished)\/([^/]+)\//.exec(name)?.[1] ?? owners.get(name);

  const owned = new Map<string, Leftover>();
  for (const folder of ['run-resources', 'subflow-tasks-finished', 'subflow-tasks', 'conversation-workflows', 'mcp-remote-tasks']) {
    for await (const file of storedFiles(path.join(root, 'db', folder))) {
      const conversationId = ownerOf(`db/${folder}/${file.name}`);
      if (!conversationId?.match(CHAT_ID)?.includes(conversationId)) continue;
      const known = owned.get(conversationId) ?? { conversationId, bytes: 0, lastUsedAt: 0 };
      known.bytes += file.size;
      known.lastUsedAt = Math.max(known.lastUsedAt, file.mtimeMs);
      owned.set(conversationId, known);
    }
  }
  for (const conversationId of owned.keys()) if (await isChat(conversationId)) owned.delete(conversationId);
  if (!owned.size) return [];

  const ids = new Set(owned.keys());
  const mentionedBy = new Map<string, Set<string>>();
  const needed = new Set<string>();
  for await (const file of storedFiles(root, { skip: (name) => NOT_READ.test(name) })) {
    const mentioned = await retryTransientFileOperation(() => idsInFile(file, ids), { label: 'storage-care-read' });
    const owner = ownerOf(file.name);
    if (owner && ids.has(owner)) {
      mentionedBy.set(owner, new Set([...mentionedBy.get(owner) ?? [], ...mentioned]));
      continue;
    }
    idsIn(file.name, ids, mentioned);
    for (const id of mentioned) needed.add(id);
  }
  for (const [id, { lastUsedAt }] of owned) if (lastUsedAt > now - SETTLED_AFTER_MS) needed.add(id);
  for (const id of needed) for (const also of mentionedBy.get(id) ?? []) needed.add(also);

  return [...owned.values()]
    .filter(({ conversationId }) => !needed.has(conversationId))
    .sort((left, right) => left.lastUsedAt - right.lastUsedAt);
}

export async function isChat(conversationId: string): Promise<boolean> {
  if (getConversationStates().has(conversationId)) return true;
  try {
    await retryTransientFileOperation(() => fs.access(conversationStateFile(conversationId)), { label: 'storage-care-look' });
    return true;
  } catch (error) {
    if (isNotThere(error)) return false;
    throw error;
  }
}
