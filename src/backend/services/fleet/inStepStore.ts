import { randomBytes } from 'node:crypto';
import { FLEET_KEPT_KINDS, type FleetItemFingerprint, type FleetKeptKind, type FleetLeftAloneReason, type FleetProblem } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { DamagedFleetFileError, inFleetQueue, readFleetFileCached, writeFleetFile } from './store';

const log = createLogger('backend/services/fleet/inStepStore');

/**
 * `<data>/fleet/keep-in-step.json` (docs/features/fleet.md, "Keeping a machine in step"): which machines this FLUJO
 * keeps in step with which workspace, and for every item the two states last known to belong together. It holds
 * fingerprints only, never an item or a key.
 */

const FILE = 'keep-in-step.json';

/** One item and what is known of it there. An empty record: it was offered for an agent, and that machine had its own. */
export interface ItemRecord {
  /** The two states that belong together since the item last went over: this FLUJO's and the other machine's. */
  here?: FleetItemFingerprint;
  there?: FleetItemFingerprint;
  /** Why the item did not go over, for the state `mine` of it here; asked again when it changes, and later. */
  open?: { mine: FleetItemFingerprint; at: number; leftAlone?: FleetLeftAloneReason; problem?: FleetProblem };
  /** The person chose "Replace there". */
  replace?: true;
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

export interface InStepFile {
  version: 1;
  /** Makes the fingerprints of keys useless to everybody else. */
  salt: string;
  kept: KeptMachine[];
}

function isKept(value: unknown): value is KeptMachine {
  const kept = value as Partial<KeptMachine> | null;
  return typeof kept?.workspace === 'string' && typeof kept.machineId === 'string' && typeof kept.withKeys === 'boolean'
    && Array.isArray(kept.kinds) && kept.kinds.every(kind => FLEET_KEPT_KINDS.includes(kind))
    && Boolean(kept.items) && typeof kept.items === 'object';
}

function parse(value: unknown): InStepFile | null {
  const file = value as Partial<InStepFile> | null;
  if (file?.version !== 1 || typeof file.salt !== 'string' || !Array.isArray(file.kept) || !file.kept.every(isKept)) return null;
  return file as InStepFile;
}

async function readStored(): Promise<InStepFile | null> {
  try {
    return await readFleetFileCached(FILE, parse);
  } catch (error) {
    if (!(error instanceof DamagedFleetFileError)) throw error;
    log.warn('What is kept in step with other machines cannot be read; it has to be switched on again', error);
    return null;
  }
}

export async function readInStep(): Promise<InStepFile> {
  return await readStored() ?? { version: 1, salt: randomBytes(32).toString('hex'), kept: [] };
}

export function changeInStep<T>(change: (file: InStepFile) => T): Promise<T> {
  return inFleetQueue(FILE, async () => {
    const file = structuredClone(await readInStep());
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

/** The entry of one machine changed, unless it is gone (the machine was removed meanwhile). */
export async function changeKept(workspace: string, machineId: string, change: (kept: KeptMachine) => void): Promise<void> {
  await changeInStep(file => {
    const kept = findKept(file, workspace, machineId);
    if (kept) change(kept);
  });
}
