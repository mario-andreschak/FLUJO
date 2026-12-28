import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { constants, promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import type { Flow } from '@/shared/types/flow';
import { FlowSnapshotSchema } from '@/shared/types/enduringAgent';
import { withSavedSessionScopes } from '@/shared/utils/subflowSessions';
import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { isAsideFolder } from './flowVersions';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';

const log = createLogger('backend/services/flow/personaOwnedFlows');

const together = new AsyncLocalStorage<{ isGoingOn: boolean }>();

// Authoring is infrequent. One filesystem lock gives saves, migrations and
// privacy erasure a common boundary across Next bundles and local processes.
// It never acquires a Persona lock: factory/deletion already hold that lock.
export function withFlowMutationLock<T>(task: () => Promise<T>): Promise<T> {
  return together.getStore()?.isGoingOn ? task() : withWorkspaceRuntimeLock('authoring-flows', task);
}

/** Everything `task` changes shares one turn of the lock and may happen at once, so no two of its changes may touch the same agent. */
export function changeFlowsTogether<T>(task: () => Promise<T>): Promise<T> {
  return withWorkspaceMutation(() => withFlowMutationLock(async () => {
    const turn = { isGoingOn: true };
    try {
      return await together.run(turn, task);
    } finally {
      turn.isGoingOn = false;
    }
  }));
}

async function checkedPath(relative: string): Promise<{ target: string; stats: Stats } | undefined> {
  const root = path.resolve(getWorkspaceDataDir());
  const parts = relative.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/.test(part))) {
    throw new Error('Unsafe Flow artifact path.');
  }
  let target = root;
  for (const [index, part] of ['', ...parts].entries()) {
    if (part) target = path.join(target, part);
    let stats: Stats;
    try { stats = await fs.lstat(target); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (stats.isSymbolicLink() || (index < parts.length && !stats.isDirectory())) {
      throw new Error('Flow artifacts must use real workspace directories and files.');
    }
    if (index === parts.length) return { target, stats };
  }
}

async function children(relative: string): Promise<string[]> {
  const entry = await checkedPath(relative);
  if (!entry) return [];
  if (!entry.stats.isDirectory()) throw new Error('Flow artifact collection is not a directory.');
  return (await fs.readdir(entry.target)).sort();
}

async function readArtifact(relative: string): Promise<Buffer | undefined> {
  const entry = await checkedPath(relative);
  if (!entry) return undefined;
  if (!entry.stats.isFile() || entry.stats.nlink !== 1 || entry.stats.size > 64 * 1024 * 1024) {
    throw new Error('Flow artifact is linked, not a regular file, or exceeds the 64 MiB inspection limit.');
  }
  const handle = await fs.open(entry.target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== entry.stats.ino || opened.dev !== entry.stats.dev || opened.nlink !== 1) {
      throw new Error('Flow artifact changed during inspection.');
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.length !== entry.stats.size || after.mtimeMs !== entry.stats.mtimeMs || after.ctimeMs !== entry.stats.ctimeMs) {
      throw new Error('Flow artifact changed during inspection.');
    }
    return bytes;
  } finally { await handle.close(); }
}

/** Authoritative read: empty/malformed content cannot strip an existing owner. */
export async function readStoredFlow(flowId: string): Promise<Flow | null> {
  assertSafeCollectionId(flowId);
  const bytes = await readArtifact(`db/flows/${flowId}.json`);
  if (!bytes) return null;
  const flow = withSavedSessionScopes(FlowSnapshotSchema.parse(JSON.parse(bytes.toString('utf8'))));
  if (flow.id !== flowId) throw new Error('Flow filename does not match its identity.');
  return flow;
}

export interface PersonaOwnedFlowInspection {
  flowIds: string[];
  files: Array<{ path: string; sha256: string; bytes: number; ownerEvidence: boolean }>;
}

interface FlowArtifact {
  path: string;
  source: 'flow' | 'version' | 'backup';
}

function flowIn(bytes: Buffer, flowId: string, file: FlowArtifact): Flow | undefined {
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    const flow = FlowSnapshotSchema.parse(file.source === 'flow' ? value : value.flow);
    if (flow.id !== flowId && !(file.source === 'version' && isAsideFolder(flowId))) throw new Error('Flow artifact identity mismatch.');
    return flow;
  } catch (error) {
    log.warn(`${file.path} is damaged, so it does not say whose it is`, error);
    return undefined;
  }
}

/**
 * Caller holds the authoring lock for the complete inspection/erasure. What is damaged belongs to the Persona when
 * another record of the same Flow says so; otherwise it stays where it is and keeps nobody from deleting a Persona.
 */
export async function inspectPersonaOwnedFlowsWithinLock(personaId: string): Promise<PersonaOwnedFlowInspection> {
  assertSafeCollectionId(personaId);
  const candidates = new Map<string, FlowArtifact[]>();
  const unread = new Map<string, unknown>();
  const add = (id: string, file: string, source: FlowArtifact['source']) => {
    const list = candidates.get(id) ?? []; list.push({ path: file, source }); candidates.set(id, list);
  };
  for (const collection of ['flows', 'flow-behavior-rules-backups'] as const) {
    for (const filename of await children(`db/${collection}`)) {
      // Include atomic-write residue and corruption backups for an owned Flow.
      const match = /^([A-Za-z0-9_-]+)\.json(?:$|\.)/.exec(filename);
      if (match) add(match[1], `db/${collection}/${filename}`, collection === 'flows' ? 'flow' : 'backup');
    }
  }
  for (const id of await children('db/flow-versions')) {
    try {
      assertSafeCollectionId(id);
      for (const filename of await children(`db/flow-versions/${id}`)) {
        add(id, `db/flow-versions/${id}/${filename}`, 'version');
      }
    } catch (error) {
      unread.set(id, error);
    }
  }
  const result: PersonaOwnedFlowInspection = { flowIds: [], files: [] };
  for (const [flowId, files] of [...candidates].sort(([a], [b]) => a.localeCompare(b))) {
    const inspected: PersonaOwnedFlowInspection['files'] = [];
    const owners = new Set<string>();
    let current: Flow | undefined;
    for (const file of files) {
      const bytes = await readArtifact(file.path).catch((error) => {
        unread.set(flowId, error);
        return undefined;
      });
      if (!bytes) continue;
      const flow = flowIn(bytes, flowId, file);
      const owner = flow?.personaOwnership?.personaId;
      if (owner) owners.add(owner);
      if (file.path === `db/flows/${flowId}.json`) current = flow;
      inspected.push({ path: file.path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, ownerEvidence: owner === personaId });
    }
    if (!owners.has(personaId)) continue;
    if (unread.has(flowId)) throw unread.get(flowId);
    if (owners.size !== 1) throw new Error('Flow history has conflicting Persona ownership; repair it before deletion.');
    if (current && current.personaOwnership?.personaId !== personaId) {
      throw new Error('An owned Flow history conflicts with a shared current Flow.');
    }
    result.flowIds.push(flowId);
    // Retain ownership-bearing evidence until all unattributed residue is gone.
    // A crash then leaves enough evidence for the same deletion intent to retry.
    result.files.push(...inspected.sort((a, b) => Number(a.ownerEvidence) - Number(b.ownerEvidence) || a.path.localeCompare(b.path)));
  }
  return result;
}

export async function erasePersonaOwnedFlowFilesWithinLock(inspection: PersonaOwnedFlowInspection): Promise<void> {
  for (const file of inspection.files) {
    const current = await readArtifact(file.path);
    if (!current || createHash('sha256').update(current).digest('hex') !== file.sha256) {
      throw new Error('Flow artifact changed before Persona erasure; retry deletion.');
    }
    const entry = await checkedPath(file.path);
    if (!entry) throw new Error('Flow artifact disappeared before Persona erasure.');
    await fs.unlink(entry.target);
  }
}
