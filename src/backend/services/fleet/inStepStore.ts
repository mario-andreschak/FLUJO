import { randomBytes } from 'node:crypto';
import { FLEET_KEPT_KINDS, type FleetCopyItem, type FleetItemFingerprint, type FleetKeptKind, type FleetLeftAloneReason, type FleetProblem } from '@/shared/types/fleet';
import { DEFAULT_WORKSPACE, getCurrentWorkspace } from '@/utils/workspace';
import { recordFleetEvent } from './events';
import { DamagedFleetFileError, inFleetQueue, readFleetFile, readFleetFileCached, setFleetFileAside, writeFleetFile } from './store';

/**
 * `<data>/fleet/keep-in-step.json` (docs/features/fleet.md, "Keeping a machine in step"): which machines this FLUJO
 * keeps in step with which workspace, for every item the two states last known to belong together, and what other
 * machines brought here. It holds fingerprints only, never an item or a key.
 */

const FILE = 'keep-in-step.json';

export const itemKey = (item: FleetCopyItem) => `${item.kind}:${item.id}`;

/** One item and what is known of it there. An empty record: it was offered for an agent, and that machine had its own. */
export interface ItemRecord {
  /**
   * The two states that belong together since the item last went over: this FLUJO's and the other machine's. There is
   * no `here` while an answer is out, so an answer that never comes leaves the item to be sent again.
   */
  here?: FleetItemFingerprint;
  there?: FleetItemFingerprint;
  /** Why the item did not go over, for the state `mine` of it here; asked again when it changes, and later. */
  open?: { mine: FleetItemFingerprint; at: number; leftAlone?: FleetLeftAloneReason; problem?: FleetProblem };
  /** The person chose "Replace there", and which choice that was. */
  replace?: true | string;
  /** The app was renamed here since and still has this name there. */
  formerly?: string;
}

export interface KeptMachine {
  workspace: string;
  machineId: string;
  kinds: FleetKeptKind[];
  withKeys: boolean;
  items: Record<string, ItemRecord>;
  /** Why nothing could be sent the last time. */
  problem?: FleetProblem;
}

/** An item another machine brought here. */
export interface Receipt {
  /** The item here as the other machine left it, or as it last got it from here. */
  left?: FleetItemFingerprint;
  /** What the other machine took the item here for when it brought `left`. While it says the same, it never heard of `left`. */
  heard?: FleetItemFingerprint;
  /** The choice "Replace there" that brought `left`. */
  replaced?: string;
  /** What is being stored right now. */
  arriving?: FleetItemFingerprint;
}

export interface InStepFile {
  version: 1;
  /** Makes the fingerprints of keys useless to everybody else. */
  salt: string;
  kept: KeptMachine[];
  received: Array<{ machineId: string; workspace: string; items: Record<string, Receipt> }>;
}

function isKept(value: unknown): value is KeptMachine {
  const kept = value as Partial<KeptMachine> | null;
  return typeof kept?.workspace === 'string' && typeof kept.machineId === 'string' && typeof kept.withKeys === 'boolean'
    && Array.isArray(kept.kinds)
    && Boolean(kept.items) && typeof kept.items === 'object';
}

const isKnownKind = (kind: FleetKeptKind) => FLEET_KEPT_KINDS.includes(kind);

/** Entries and kinds only a later FLUJO knows are left out; the rest goes on. */
function parse(value: unknown): InStepFile | null {
  const file = value as Partial<InStepFile> | null;
  if (file?.version !== 1 || typeof file.salt !== 'string' || !Array.isArray(file.kept)) return null;
  return {
    version: 1, salt: file.salt, received: file.received ?? [],
    kept: file.kept.filter(isKept).map(kept => ({ ...kept, kinds: kept.kinds.filter(isKnownKind) })),
  };
}

/** Reads the file in its queue. A damaged one is kept beside it, and the activity says why everything is switched off. */
async function readOrStartAnew(): Promise<InStepFile | null> {
  try {
    return await readFleetFile(FILE, parse);
  } catch (error) {
    if (!(error instanceof DamagedFleetFileError)) throw error;
    await setFleetFileAside(FILE);
    recordFleetEvent({
      kind: 'problem', problem: error.problem,
      text: `The file that says which machines are kept up to date is damaged and was moved aside (${FILE}.damaged). Switch it on again for each machine.`,
    });
    return null;
  }
}

async function readStored(): Promise<InStepFile | null> {
  try {
    return await readFleetFileCached(FILE, parse);
  } catch (error) {
    if (!(error instanceof DamagedFleetFileError)) throw error;
    return inFleetQueue(FILE, readOrStartAnew);
  }
}

const emptyFile = (): InStepFile => ({ version: 1, salt: randomBytes(32).toString('hex'), kept: [], received: [] });

export async function readInStep(): Promise<InStepFile> {
  return await readStored() ?? emptyFile();
}

export function changeInStep<T>(change: (file: InStepFile) => T): Promise<T> {
  return inFleetQueue(FILE, async () => {
    const file = structuredClone(await readOrStartAnew() ?? emptyFile());
    const result = change(file);
    await writeFleetFile(FILE, file);
    return result;
  });
}

/** The fingerprints other machines hold are made with this, so it is saved before the first one is handed out. */
export async function fingerprintSalt(): Promise<string> {
  return (await readStored())?.salt ?? changeInStep(file => file.salt);
}

export function findKept(file: InStepFile, workspace: string, machineId: string): KeptMachine | undefined {
  return file.kept.find(kept => kept.workspace === workspace && kept.machineId === machineId);
}

/** What the workspace of another machine brought here. In `changeInStep` a new entry becomes part of the file. */
export function receivedFrom(file: InStepFile, machineId: string, workspace: string): Record<string, Receipt> {
  const known = file.received.find(entry => entry.machineId === machineId && entry.workspace === workspace);
  if (known) return known.items;
  const items: Record<string, Receipt> = {};
  file.received = [...file.received, { machineId, workspace, items }];
  return items;
}

/** What is known of an app goes with it to its new name. */
export async function renameAppInStep(from: string, to: string): Promise<void> {
  const workspace = getCurrentWorkspace();
  const oldKey = itemKey({ kind: 'mcp-server', id: from });
  const newKey = itemKey({ kind: 'mcp-server', id: to });
  const placesIn = (file: InStepFile) => ({
    kept: file.kept.filter(kept => kept.workspace === workspace && kept.items[oldKey]),
    received: workspace === DEFAULT_WORKSPACE ? file.received.filter(({ items }) => items[oldKey]) : [],
  });
  const known = placesIn(await readInStep());
  if (known.kept.length + known.received.length === 0) return;
  await changeInStep(file => {
    const { kept, received } = placesIn(file);
    for (const { items } of kept) {
      const formerly = items[oldKey].formerly ?? from;
      items[newKey] = { ...items[oldKey], formerly: formerly === to ? undefined : formerly };
      delete items[oldKey];
    }
    for (const { items } of received) {
      items[newKey] = items[oldKey];
      delete items[oldKey];
    }
  });
}

/** The entry of one machine changed, unless it is gone (the machine was removed meanwhile). */
export async function changeKept(workspace: string, machineId: string, change: (kept: KeptMachine) => void): Promise<void> {
  await changeInStep(file => {
    const kept = findKept(file, workspace, machineId);
    if (kept) change(kept);
  });
}
