/**
 * Persistent flow version history: every time an EXISTING flow is overwritten
 * (builder save, update_flow, revert), the superseded definition is archived to
 * db/flow-versions/<flowId>/<versionId>.json before it is lost, capped at the
 * most recent MAX_VERSIONS_PER_FLOW entries. This is what makes update_flow's
 * full-replace semantics safe to hand to a model: any replaced definition can
 * be inspected (read_flow_version) and restored (revert_flow) — and because a
 * revert goes through saveFlow, the reverted-away definition is archived too,
 * so jumping back is itself reversible.
 *
 * Storage piggybacks on the collection helpers (atomic writes, safe-id guard):
 * the collection name is `flow-versions/<flowId>`, which nests one directory
 * per flow under db/. Archiving is best-effort by contract — callers must
 * never fail a save because history could not be written.
 */
import path from 'path';
import { promises as fs } from 'fs';
import omit from 'lodash/omit';
import type { MachineChangeView } from '@/shared/types/fleet';
import { Flow } from '@/shared/types/flow';
import { VERSION_IN_USE } from '@/shared/types/flow/versions';
import type { TrashEntry } from '@/shared/types/trash';
import { FlowSnapshotSchema } from '@/shared/types/enduringAgent';
import { inTodaysForm } from '@/shared/utils/savedAgentForm';
import {
  saveCollectionItem,
  loadCollectionItem,
  deleteCollectionItem,
  listCollectionItems,
  assertSafeCollectionId,
} from '@/utils/storage/backend';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { createLogger } from '@/utils/logger';
import { replaceFileWithRetry } from '@/utils/transientFileRetry';
import { agentAsNow } from '@/backend/services/mcp/appNames';
import { lastChangeTo, listHistory } from '@/backend/services/sharedItems/history';
import { itemRevision } from '@/backend/services/sharedItems/kinds';
import { flowDifference, type FlowDifference } from '@/shared/utils/flowDifference';
import type { FlowPlace } from '@/shared/utils/flowPlaces';
import { isSame } from '@/shared/utils/mergeFlows';

const log = createLogger('backend/services/flow/flowVersions');

/** Somebody wrote in the same places at the same time, and theirs is in the agent now instead of what this version has. */
export interface ReplacedValues {
  places: FlowPlace[];
  /** Their name, where several people sign in. */
  by?: string;
}

export interface FlowVersionRecord {
  versionId: string;
  flowId: string;
  /** When the version was archived (= when it was superseded), ms epoch. */
  savedAt: number;
  /** The complete superseded definition. */
  flow: Flow;
  /** The linked machine whose work made this version (#1926); left out when the person here saved it. */
  changedBy?: MachineChangeView['by'][number];
  /** The person who made this version, where several people sign in. */
  person?: string;
  replaced?: ReplacedValues;
}

export interface FlowVersionSummary {
  versionId: string;
  savedAt: number;
  name: string;
  nodeCount: number;
  edgeCount: number;
  changedBy?: FlowVersionRecord['changedBy'];
  person?: string;
  replaced?: ReplacedValues;
  /** When this version came to be; when it was replaced is `savedAt`. */
  madeAt?: number;
  /** What it did in another way than the version before it. Missing for the first one. */
  difference?: FlowDifference;
  /** The agent as it is now, not an earlier version. */
  isInUse?: true;
}

const personWhoMade = async (flow: Flow): Promise<string | undefined> =>
  lastChangeTo(await listHistory('flow', flow.id), itemRevision('flow', flow))?.actor.name;

export const MAX_VERSIONS_PER_FLOW = 25;

function versionsCollection(flowId: string): string {
  // The flowId becomes a directory segment — hold it to the same safe-id rule
  // as collection item ids (path-traversal guard).
  assertSafeCollectionId(flowId);
  return `flow-versions/${flowId}`;
}

/** Sortable id: ms timestamp (fixed 13 digits until 2286) + collision suffix. */
function newVersionId(savedAt: number): string {
  return `${savedAt}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Archive a superseded flow definition. Returns the new version id, or null
 * when archiving failed (best-effort — never throws).
 */
export async function archiveFlowVersion(
  previous: Flow, changedBy: FlowVersionRecord['changedBy'] | null = null, replaced?: ReplacedValues,
): Promise<string | null> {
  try {
    const collection = versionsCollection(previous.id);
    const savedAt = Date.now();
    const versionId = newVersionId(savedAt);
    const canonicalPrevious = FlowSnapshotSchema.parse(previous);
    const person = await personWhoMade(previous);
    const record: FlowVersionRecord = {
      versionId,
      flowId: canonicalPrevious.id,
      savedAt,
      flow: canonicalPrevious,
      ...(changedBy ? { changedBy } : {}),
      ...(person ? { person } : {}),
      ...(replaced ? { replaced } : {}),
    };
    await saveCollectionItem(collection, versionId, record);
    await pruneOldVersions(previous.id);
    return versionId;
  } catch (error) {
    log.warn(`Could not archive a version of flow ${previous.id}`, error);
    return null;
  }
}

async function pruneOldVersions(flowId: string): Promise<void> {
  const collection = versionsCollection(flowId);
  const records = await listCollectionItems<FlowVersionRecord>(collection);
  if (records.length <= MAX_VERSIONS_PER_FLOW) return;
  const excess = records
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(MAX_VERSIONS_PER_FLOW);
  for (const record of excess) {
    try {
      await deleteCollectionItem(collection, record.versionId);
    } catch (error) {
      log.warn(`Could not prune version ${record.versionId} of flow ${flowId}`, error);
    }
  }
}

/** Version summaries for a flow, newest first, with the agent as it is `now` before them. What a change and its undo left the same stands there once. Empty when there is no history. */
export async function listFlowVersions(flowId: string, now?: Flow): Promise<FlowVersionSummary[]> {
  const records = (await listCollectionItems<FlowVersionRecord>(versionsCollection(flowId))).sort((a, b) => b.savedAt - a.savedAt);
  const person = now && await personWhoMade(now);
  const inUse: FlowVersionRecord[] = now ? [{ versionId: VERSION_IN_USE, flowId, savedAt: now.updatedAt ?? Date.now(), flow: now, ...(person ? { person } : {}) }] : [];
  const contentOf = ({ flow }: FlowVersionRecord) => flow && omit(inTodaysForm(flow), 'updatedAt');
  return [...inUse, ...records]
    .filter((record, index, all) => index === 0 || !isSame(contentOf(record), contentOf(all[index - 1])))
    .map((r, index, versions) => ({
      versionId: r.versionId,
      savedAt: r.savedAt,
      name: r.flow?.name ?? 'unknown',
      ...(r.versionId === VERSION_IN_USE ? { isInUse: true as const } : {}),
      nodeCount: r.flow?.nodes?.length ?? 0,
      edgeCount: r.flow?.edges?.length ?? 0,
      ...(r.changedBy ? { changedBy: r.changedBy } : {}),
      ...(r.person ? { person: r.person } : {}),
      ...(r.replaced ? { replaced: r.replaced } : {}),
      ...(r.flow?.updatedAt ? { madeAt: r.flow.updatedAt } : {}),
      ...(r.flow && versions[index + 1]?.flow ? { difference: flowDifference(inTodaysForm(versions[index + 1].flow), inTodaysForm(r.flow)) } : {}),
    }));
}

export async function getFlowVersion(flowId: string, versionId: string): Promise<FlowVersionRecord | null> {
  try {
    const record = await loadCollectionItem<FlowVersionRecord | null>(
      versionsCollection(flowId),
      versionId,
      null,
    );
    return record
      ? { ...record, flow: inTodaysForm(await agentAsNow(FlowSnapshotSchema.parse(record.flow), record.flow.updatedAt ?? record.savedAt)) }
      : null;
  } catch (error) {
    log.debug(`getFlowVersion: could not load ${flowId}/${versionId}`, error);
    return null;
  }
}

/** The versions of a deleted flow wait under the name of its trash item, so whoever gets its id never shows them. */
export const asideFolder = (trashId: string): string => `deleted-${trashId}`;
export const isAsideFolder = (folder: string): boolean => folder.startsWith('deleted-');

type DeletedFlow = Pick<TrashEntry, 'id' | 'itemId' | 'deletedAt'>;

/** Where the versions of a deleted flow lie: set aside, or still under its id, where they are older than its deletion. */
async function versionsOfDeleted({ id, itemId, deletedAt }: DeletedFlow): Promise<{ folder: string; records: FlowVersionRecord[] }> {
  const aside = await listCollectionItems<FlowVersionRecord>(versionsCollection(asideFolder(id)));
  if (aside.length > 0) return { folder: asideFolder(id), records: aside };
  const underId = await listCollectionItems<FlowVersionRecord>(versionsCollection(itemId));
  return { folder: itemId, records: underId.filter(({ savedAt }) => savedAt <= deletedAt) };
}

/** The versions of a deleted flow follow it to the id it comes back under. */
export async function bringVersionsBack(deleted: DeletedFlow, flowId: string): Promise<void> {
  const { folder, records } = await versionsOfDeleted(deleted);
  if (folder === flowId) return;
  for (const record of records) {
    await saveCollectionItem(versionsCollection(flowId), record.versionId, { ...record, flowId, flow: { ...record.flow, id: flowId } });
    await deleteCollectionItem(versionsCollection(folder), record.versionId);
  }
}

/** The whole folder moves in one step, so a stop in between leaves nothing under the id. */
export async function setVersionsAside({ id, itemId }: DeletedFlow): Promise<void> {
  const [from, to] = [itemId, asideFolder(id)].map(folder => path.join(getWorkspaceDataDir(), 'db', versionsCollection(folder)));
  await replaceFileWithRetry(from, to, { label: 'flow-versions-aside' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export async function forgetVersionsOfDeleted(deleted: DeletedFlow): Promise<void> {
  const { folder, records } = await versionsOfDeleted(deleted);
  for (const { versionId } of records) await deleteCollectionItem(versionsCollection(folder), versionId);
  await fs.rm(path.join(getWorkspaceDataDir(), 'db', versionsCollection(asideFolder(deleted.id))), { recursive: true, force: true });
}

/** Remove a flow's entire version history and what its tests left (used when the flow is deleted). Best-effort. */
export async function wipeFlowVersions(flowId: string): Promise<void> {
  try {
    assertSafeCollectionId(flowId);
    await fs.rm(path.join(getWorkspaceDataDir(), 'db', 'flow-versions', flowId), { recursive: true, force: true });
    await (await import('@/backend/services/harness/worker')).deleteHarnessOwner({ kind: 'flow', flowId });
  } catch (error) {
    log.warn(`Could not remove version history of flow ${flowId}`, error);
  }
}
