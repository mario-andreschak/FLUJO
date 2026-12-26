import { identityDigest } from '@/backend/utils/identityDigest';
import type { PersonaApps } from '@/backend/services/enduringAgents/personaCopy';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import type { MachineChangeKind, MachineChangeView } from '@/shared/types/fleet';
import { MCP_SIGN_IN_FIELDS } from '@/backend/services/sharedItems/secrets';
import { shadowRepoService, type FileVersions } from '@/backend/services/snapshot/ShadowRepoService';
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
  kind: MachineChangeKind;
  itemId: string;
  name: string;
  /**
   * The item before the first change, as it was stored, or null for a new one. `files`: the id of a saved state that
   * holds each changed file as it was just before this work first touched it.
   */
  before: unknown;
  deleted?: true;
  parts?: PersonaParts;
  files?: FileVersions[];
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
  await saveCollectionItem<MachineChange>(COLLECTION, id, { ...change, id, by });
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

/**
 * Called after the work of a linked machine changed files in the project folder `root`. A file the person changed since
 * that work last touched it starts anew, as an item does when the person saves it: how they left it is what comes back.
 */
export async function noteFileChanges(root: string, changed: readonly FileVersions[]): Promise<void> {
  const machineId = linkedMachineAtWork();
  if (!machineId || changed.length === 0) return;
  const id = recordId('files', root);
  try {
    await inChangeQueue(async () => {
      const noted = await readChange(id);
      const earlier = noted && await shadowRepoService.isAvailable(root, String(noted.before)) ? noted : null;
      const files = new Map(earlier?.files?.map(file => [file.path, file]));
      const added: FileVersions[] = [];
      for (const file of changed) {
        const first = files.get(file.path);
        const goesOn = first?.now === file.was;
        const was = first && goesOn ? first.was : file.was;
        if (was === file.now) files.delete(file.path);
        else files.set(file.path, { ...file, was });
        if (!goesOn && was !== file.now) added.push(file);
      }
      if (files.size === 0) {
        await deleteCollectionItem(COLLECTION, id);
        return;
      }
      const save = (state: string) => saveChange({
        kind: 'files', itemId: root, name: root.split(/[\\/]/).filter(Boolean).at(-1) ?? root,
        before: state, files: [...files.values()],
      }, earlier?.by ?? [], machineId);
      if (earlier && added.length === 0) await save(String(earlier.before));
      else await shadowRepoService.addToState(root, earlier ? String(earlier.before) : null, added, save);
    });
  } catch (error) {
    log.warn(`Could not note who changed files in ${root}`, error);
  }
}

/** The saved states that notes about changed files need. */
export async function notedFileStates(): Promise<string[]> {
  return (await listCollectionItems<MachineChange>(COLLECTION)).filter(change => change.kind === 'files').map(change => String(change.before));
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

/** The other files of a change are settled. */
export async function keepOnlyFiles(id: string, paths: readonly string[]): Promise<void> {
  await inChangeQueue(async () => {
    const change = await readChange(id);
    const files = change?.files?.filter(file => paths.includes(file.path));
    if (change) await saveCollectionItem<MachineChange>(COLLECTION, id, { ...change, files });
  });
}

/** Forgets changes: the person saw them, or the items are erased for good. */
export async function forgetMachineChanges(kind: MachineChangeKind, itemIds: readonly string[]): Promise<void> {
  await inChangeQueue(async () => {
    for (const itemId of itemIds) await deleteCollectionItem(COLLECTION, recordId(kind, itemId));
  });
}

export async function machineChangeView(change: MachineChange): Promise<MachineChangeView> {
  const { goesOnIn } = await import('@/backend/services/snapshot/toolCallFiles');
  return {
    ...(change.kind === 'files' && goesOnIn(change.itemId) ? { goesOn: true } : {}),
    id: change.id, kind: change.kind, itemId: change.itemId, name: change.name, what: whatChanged(change),
    by: await Promise.all(change.by.map(async entry => ({ ...entry, name: await machineName(entry.machineId) ?? entry.name }))),
  };
}

/** Every change in this workspace the person has not settled yet, newest first. */
export async function listMachineChanges(): Promise<MachineChangeView[]> {
  const views = await Promise.all((await listCollectionItems<MachineChange>(COLLECTION)).map(machineChangeView));
  return views.sort((a, b) => (b.by.at(-1)?.at ?? 0) - (a.by.at(-1)?.at ?? 0));
}
