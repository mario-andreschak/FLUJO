import { randomUUID } from 'node:crypto';
import { identityDigest } from '@/backend/utils/identityDigest';
import type { PersonaApps } from '@/backend/services/enduringAgents/personaCopy';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import type { MachineChangeKind, MachineChangeView } from '@/shared/types/fleet';
import { MCP_SIGN_IN_FIELDS } from '@/backend/services/sharedItems/secrets';
import { askEarlierFiles, type Selection } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { deleteCollectionItem, listCollectionItems, loadCollectionItem, runInWriteChain, saveCollectionItem } from '@/utils/storage/backend';
import { createLogger } from '@/utils/logger';
import { linkedMachineAtWork } from './fleetCaller';

/**
 * What the work of linked machines changed here (#1926). Nothing waits for an approval: each item keeps how it looked
 * before the first change the person has not seen yet, so they can compare and take it back. The record sits beside
 * the item, never in it, so copies, exports and packages do not carry it. The person's own save of the item ends it.
 */

const log = createLogger('backend/services/fleet/machineChanges');
const COLLECTION = 'machine-changes';
const NOT_CONTENT: ReadonlySet<string> = new Set(['createdAt', 'updatedAt', ...MCP_SIGN_IN_FIELDS]);
export const ENGLISH_KIND: Record<MachineChangeKind, string> = {
  agent: 'the agent', model: 'the AI model', app: 'the app', persona: 'the agent with memory', files: 'files in', setting: 'the setting',
};

/**
 * What an agent with memory has beside its settings, as it was before the first change: the apps it may use, and each
 * changed memory (null for a new one) with the status the change gave it. A memory with another status by now was
 * corrected or forgotten since, and stays that way.
 */
export interface PersonaParts {
  apps?: PersonaApps;
  memories: Record<string, { was: MemoryItem | null; now: MemoryItem['status'] }>;
}

export interface MachineChange {
  id: string;
  /** Missing only on notes saved by an older FLUJO. */
  revision?: string;
  kind: MachineChangeKind;
  itemId: string;
  name: string;
  /**
   * The item before the first change, as it was stored, or null for a new one. `files`: the first call that changed
   * something there (`services/earlierFiles`); FLUJO 3.52 and older noted a saved state of the folder and `files`.
   */
  before: unknown;
  deleted?: true;
  parts?: PersonaParts;
  files?: Array<{ path: string; was: string | null; now: string | null }>;
  /** The others are settled. */
  left?: string[];
  by: MachineChangeView['by'];
}

interface ItemSave {
  itemId: string;
  name: string;
  before: object | null;
  after: object | null;
  /** The id the item had before this save, when it changed. */
  renamedFrom?: string;
}

function recordId(kind: MachineChangeKind, itemId: string): string {
  return `${kind}-${identityDigest(itemId).slice(0, 40)}`;
}

/** The parts of an item a person set, without dates and live sign-ins. */
export function contentOf(item: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([key]) => !NOT_CONTENT.has(key)));
}

/** How a setting's value is kept in a change, since it can be a plain word or number. */
export function settingContent(value: unknown): { value: unknown } | null {
  return value === null || value === undefined ? null : { value };
}

/** The same text for the same content, whatever the order of its fields. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);
}

/** Whether two saves of an item (or none) hold the same, apart from dates and live sign-ins. */
export function sameContent(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return !a && !b;
  return canonical(contentOf(a)) === canonical(contentOf(b));
}

function whatChanged(change: Pick<MachineChange, 'before' | 'deleted'>): MachineChangeView['what'] {
  if (change.deleted) return 'deleted';
  return change.before === null ? 'added' : 'changed';
}

async function machineName(machineId: string): Promise<string | null> {
  const { getLink, linkName } = await import('./links');
  const link = await getLink(machineId, { includeRevoked: true }).catch(() => null);
  return link ? linkName(link) : null;
}

async function saveChange(change: Omit<MachineChange, 'id' | 'by'>, earlier: MachineChangeView['by'], machineId: string): Promise<void> {
  const name = await machineName(machineId) ?? machineId;
  const by = [...earlier.filter(entry => entry.machineId !== machineId), { machineId, name, at: Date.now() }];
  const id = recordId(change.kind, change.itemId);
  await saveCollectionItem<MachineChange>(COLLECTION, id, { ...change, id, revision: randomUUID(), by });
  if (earlier.some(entry => entry.machineId === machineId)) return;
  const { recordFleetEvent } = await import('./events');
  const what = whatChanged(change);
  recordFleetEvent({
    kind: 'change', machineId, changed: { kind: change.kind, what, name: change.name },
    text: `${name} ${what} ${ENGLISH_KIND[change.kind]} "${change.name}"`,
  });
}

const readChange = (id: string) => loadCollectionItem<MachineChange | null>(COLLECTION, id, null);
const inChangeQueue = <T>(task: () => Promise<T>) => runInWriteChain(`${COLLECTION}/all`, task);

/** A setting is saved together with the note about it, one save after the other. */
export const inSettingTurn = <T>(key: string, task: () => Promise<T>) => runInWriteChain(`setting-with-its-note/${key}`, task);

/**
 * Called after an item was saved or deleted. In a linked machine's work the change is kept for the person to look at;
 * otherwise the item is as the person wants it. FLUJO also saves items for its own upkeep (a renewed sign-in), which
 * changes nothing here. Never throws: the save itself is already done.
 */
export async function noteItemSave(kind: Exclude<MachineChangeKind, 'files'>, save: ItemSave): Promise<void> {
  if (sameContent(save.before, save.after)) return;
  const machineId = linkedMachineAtWork();
  const ids = [save.itemId, ...(save.renamedFrom ? [save.renamedFrom] : [])].map(itemId => recordId(kind, itemId));
  try {
    await inChangeQueue(async () => {
      if (machineId) {
        const earlier = await readChange(ids.at(-1)!);
        const before = earlier ? earlier.before : save.before;
        if (!sameContent(before, save.after) || earlier?.parts) {
          await saveChange({
            kind, itemId: save.itemId, name: save.name, before, ...(save.after ? {} : { deleted: true as const }), ...(earlier?.parts ? { parts: earlier.parts } : {}),
          }, earlier?.by ?? [], machineId);
          ids.shift();
        }
      }
      for (const id of ids) await deleteCollectionItem(COLLECTION, id);
    });
  } catch (error) {
    log.warn(`Could not note who changed the ${kind} "${save.name}"; the change itself is saved`, error);
  }
}

/** Called after a copy replaced apps or memories of the agent with memory `itemId`, which its settings do not hold. */
export async function notePersonaParts({ itemId, name, settings }: { itemId: string; name: string; settings: object }, parts: PersonaParts): Promise<void> {
  const machineId = linkedMachineAtWork();
  if (!machineId || (!parts.apps && Object.keys(parts.memories).length === 0)) return;
  try {
    await inChangeQueue(async () => {
      const earlier = await readChange(recordId('persona', itemId));
      if (earlier?.before === null) return;
      const memories = { ...earlier?.parts?.memories };
      for (const [id, change] of Object.entries(parts.memories)) {
        const first = memories[id];
        memories[id] = first && first.now === change.was?.status ? { ...change, was: first.was } : change;
      }
      const apps = earlier?.parts?.apps ?? parts.apps;
      await saveChange({
        kind: 'persona', itemId, name, before: earlier ? earlier.before : settings, parts: { memories, ...(apps ? { apps } : {}) },
      }, earlier?.by ?? [], machineId);
    });
  } catch (error) {
    log.warn(`Could not note who changed what "${name}" remembers; the change itself is saved`, error);
  }
}

/** What linked machines changed in the folder of this change since the person last looked. */
export async function filesOfMachines({ itemId, before, files = [], by }: MachineChange): Promise<Extract<Selection, { machine: true }>> {
  const { takeOverMachineChange } = await import('@/backend/services/earlierFiles/oldFileStates');
  const from = typeof before === 'number' ? before : await takeOverMachineChange(itemId, String(before), files, by[0].machineId, by[0].at);
  return { machine: true, folder: itemId, from };
}

/** Called after a call of a linked machine's work changed files in `folder`. */
export async function noteFileChanges(folder: string, call: number): Promise<void> {
  const machineId = linkedMachineAtWork();
  if (!machineId) return;
  const id = recordId('files', folder);
  try {
    await inChangeQueue(async () => {
      const earlier = await readChange(id);
      const earlierSelection = earlier ? await filesOfMachines(earlier) : undefined;
      const selection: Selection = {
        machine: true,
        folder,
        from: earlierSelection ? Math.min(earlierSelection.from, call) : call,
      };
      const { files } = await askEarlierFiles('list', { selection });
      if (files.length === 0) await deleteCollectionItem(COLLECTION, id);
      else {
        await saveChange({
          kind: 'files', itemId: folder, name: folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder, before: selection.from,
        }, earlier?.by ?? [], machineId);
      }
    });
  } catch (error) {
    log.warn(`Could not note who changed files in ${folder}`, error);
  }
}

/** The change `id` names, or null when there is none (any more). */
export async function getMachineChange(id: string): Promise<MachineChange | null> {
  return /^[a-z]+-[0-9a-f]{40}$/.test(id) ? readChange(id) : null;
}

/** Who changed this item since the person last saved it, or null when nobody did. */
export async function itemChangedBy(kind: MachineChangeKind, itemId: string): Promise<MachineChangeView['by'][number] | null> {
  const change = await readChange(recordId(kind, itemId)).catch(() => null);
  return change?.by.at(-1) ?? null;
}

/**
 * The person settled the files of `seen`, all but `left`. What the other machine did meanwhile was noted in the same
 * change and nobody has seen it, so the change goes on with it.
 */
export async function settleFiles(seen: MachineChange, left: string[]): Promise<void> {
  await inChangeQueue(async () => {
    const change = await readChange(seen.id);
    if (!change) return;
    const isNotedAnew = change.by.at(-1)!.at !== seen.by.at(-1)!.at;
    const open = isNotedAnew ? (await askEarlierFiles('list', { selection: await filesOfMachines(change) })).files : left;
    if (open.length === 0) await deleteCollectionItem(COLLECTION, change.id);
    else if (!isNotedAnew) await saveCollectionItem<MachineChange>(COLLECTION, change.id, { ...change, left });
  });
}

/** Settles only the revision the person acted on. A newer note stays open. */
export async function settleMachineChange(id: string, revision?: string): Promise<boolean> {
  return inChangeQueue(async () => {
    const change = await readChange(id);
    if (!change) return true;
    if (revision !== undefined && machineChangeRevision(change) !== revision) return false;
    await deleteCollectionItem(COLLECTION, id);
    return true;
  });
}

/** Forgets changes: the person saw them, or the items are erased for good. */
export async function forgetMachineChanges(kind: MachineChangeKind, itemIds: readonly string[]): Promise<void> {
  await inChangeQueue(async () => {
    for (const itemId of itemIds) await deleteCollectionItem(COLLECTION, recordId(kind, itemId));
  });
}

export function machineChangeRevision(change: MachineChange): string {
  return change.revision ?? String(change.by.at(-1)?.at ?? 0);
}

export async function machineChangeView(change: MachineChange): Promise<MachineChangeView> {
  return {
    ...(change.kind === 'files' ? { goesOn: await askEarlierFiles('isAtWork', { folder: change.itemId }) } : {}),
    id: change.id, revision: machineChangeRevision(change), kind: change.kind, itemId: change.itemId, name: change.name, what: whatChanged(change),
    by: await Promise.all(change.by.map(async entry => ({ ...entry, name: await machineName(entry.machineId) ?? entry.name }))),
  };
}

/** Every change in this workspace the person has not settled yet, newest first. */
export async function listMachineChanges(): Promise<MachineChangeView[]> {
  const views = await Promise.all((await listCollectionItems<MachineChange>(COLLECTION)).map(machineChangeView));
  return views.sort((a, b) => (b.by.at(-1)?.at ?? 0) - (a.by.at(-1)?.at ?? 0));
}
