import type { FleetIntroducer, FleetProblem } from '@/shared/types/fleet';
import { inFleetQueue, readFleetFile, writeFleetFile } from './store';

/**
 * `<data>/fleet/introductions.json` (docs/features/fleet.md, "Introductions"): whether this FLUJO introduces its
 * machines to each other, what it did for each pair, which machines must still forget one it removed, the names it
 * still has to give its machines, the invites this machine made for an introduction, and the machines whose link was
 * removed by hand, which no introduction links again. Nothing in it is secret: invites are kept by the hash of their
 * code; the code itself stays in the invite store.
 */

export const INTRODUCTIONS_FILE = 'introductions.json';

/** What this FLUJO knows about introducing two of its machines (`pairKey`). */
export interface PairRecord {
  /** `introduced`: linked by this FLUJO; `already`: they were linked before; `waiting`: tried, tries again at `nextAt`. */
  state: 'introduced' | 'already' | 'waiting';
  at: string;
  failures?: number;
  nextAt?: string;
  /** What the two machines looked like when it last failed (version, rights); a change tries again at once. */
  seen?: string;
  problem?: FleetProblem;
  /** The one of the two whose FLUJO knows no introductions yet, and which version that was. */
  tooOld?: { machineId: string; flujoVersion: string };
}

/** A machine removed here: the machines this FLUJO introduced it to still have to forget it. */
export interface ForgetRecord {
  gone: boolean;
  tell: string[];
  at: string;
  failures?: number;
  nextAt?: string;
}

/** The name to give a machine this FLUJO may change (the one the person gave it here). */
export interface NameRecord {
  name: string;
  /** The person renamed it here (otherwise only a machine this FLUJO made gets its name). */
  asked?: boolean;
  /** The name the machine took. */
  told?: string;
  /** The machine could not take it (an older FLUJO, a narrower link) while it looked like this (`version:rights`). */
  refusedOn?: string;
  failures?: number;
  nextAt?: string;
}

/** An invite this machine made for an introduction, kept by the SHA-256 of its code. */
export interface IntroductionInvite {
  meantFor: string;
  introducedBy: FleetIntroducer;
  expiresAt: string;
  /** Where the introducing FLUJO reaches `meantFor`, kept as learned addresses of the new link. */
  addresses?: string[];
}

export interface IntroductionsFile {
  version: 1;
  enabled?: boolean;
  pairs: Record<string, PairRecord>;
  forget: Record<string, ForgetRecord>;
  names: Record<string, NameRecord>;
  invites: Record<string, IntroductionInvite>;
  /**
   * Machines whose link with this one was removed without an introduction mark (by the person, on either machine),
   * with the time: no introduction links them again, however long ago, until the person links them by hand.
   */
  removed: Record<string, string>;
}

const empty = (): IntroductionsFile => ({ version: 1, pairs: {}, forget: {}, names: {}, invites: {}, removed: {} });

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parseIntroductions(value: unknown): IntroductionsFile | null {
  if (!isRecord(value) || value.version !== 1) return null;
  const part = (name: string) => (isRecord(value[name]) ? value[name] : {});
  return {
    version: 1,
    ...(typeof value.enabled === 'boolean' ? { enabled: value.enabled } : {}),
    pairs: part('pairs') as IntroductionsFile['pairs'],
    forget: part('forget') as IntroductionsFile['forget'],
    names: part('names') as IntroductionsFile['names'],
    invites: part('invites') as IntroductionsFile['invites'],
    removed: part('removed') as IntroductionsFile['removed'],
  };
}

/** The two machines of a pair in one order, so a pair has one key whichever machine is named first. */
export function pairKey(first: string, second: string): string {
  return [first, second].sort().join('|');
}

export function pairOf(key: string): [string, string] {
  const [first, second] = key.split('|');
  return [first, second];
}

export async function readIntroductions(): Promise<IntroductionsFile> {
  return (await readFleetFile(INTRODUCTIONS_FILE, parseIntroductions)) ?? empty();
}

/** Changes the file; `change` gets a copy and returns what the caller gets back. Expired invites are dropped. */
export function changeIntroductions<T>(change: (file: IntroductionsFile) => T, now = Date.now()): Promise<T> {
  return inFleetQueue(INTRODUCTIONS_FILE, async () => {
    const file = structuredClone(await readIntroductions());
    const result = change(file);
    for (const [hash, invite] of Object.entries(file.invites)) if (Date.parse(invite.expiresAt) <= now) delete file.invites[hash];
    await writeFleetFile(INTRODUCTIONS_FILE, file);
    return result;
  });
}

export async function introductionsEnabled(): Promise<boolean> {
  return (await readIntroductions()).enabled !== false;
}

/** The link with `machineId` was removed by hand: no introduction links the two again. */
export async function markLinkRemoved(machineId: string, at = new Date().toISOString()): Promise<void> {
  if ((await readIntroductions()).removed[machineId]) return;
  await changeIntroductions(file => { file.removed[machineId] ??= at; });
}

/** The person linked `machineId` by hand again: introductions may treat the two like any other pair from now on. */
export async function clearLinkRemoved(machineId: string): Promise<void> {
  if (!(await readIntroductions()).removed[machineId]) return;
  await changeIntroductions(file => { delete file.removed[machineId]; });
}

/**
 * The introduction an invite was made for, taken out so it is used once. The invite store has already checked the
 * invite itself (its time and single use) and burned it. Null for every other invite.
 */
export async function takeIntroductionInvite(codeHash: string): Promise<IntroductionInvite | null> {
  if (!(await readIntroductions()).invites[codeHash]) return null;
  return changeIntroductions(file => {
    const invite = file.invites[codeHash] ?? null;
    delete file.invites[codeHash];
    return invite;
  });
}
