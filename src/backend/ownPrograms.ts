import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { groupOf, OWN_MARK } from '../../bin/process-tree.mjs';
import { notedRuns, noteOf, notesFolder, removeNote, type RunningNote } from '../../bin/running-notes.mjs';
import { hasLauncher } from '@/backend/launcher';
import { shippedMcpAppRoot } from '@/backend/services/mcp/shippedServers';
import {
  getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, type RuntimeProcessIdentity,
} from '@/backend/services/enduringAgents/runtimeLock';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { runToEnd } from '@/utils/process/runToEnd';
import { writeFileAtomic } from '@/utils/storage/backend';

/**
 * What FLUJO started, and what that started, ends with FLUJO. Everything carries the number of this FLUJO
 * (bin/end-programs.mjs). A note on the disk says which number belongs to a FLUJO that runs, so the next start ends what
 * one that crashed or was killed left at work.
 */

const log = createLogger('backend/ownPrograms');

interface Running extends RunningNote {
  owner: RuntimeProcessIdentity;
}

const host = globalThis as typeof globalThis & { __flujoOwnPrograms?: Promise<void> };
const ownRun = () => process.env[OWN_MARK]!;

async function endProgramsOf(runs: string[], groups: Array<number | undefined>): Promise<boolean> {
  const script = path.join(shippedMcpAppRoot(), 'bin', 'end-programs.mjs');
  const { code, output } = await runToEnd([process.execPath, script, JSON.stringify({ runs, groups })], { cwd: getDataDir() });
  if (code !== 0) log.warn('Not every program of a FLUJO that ended could be ended', { output });
  return code === 0;
}

/** A note that a power cut damaged says nothing, and belongs to a FLUJO that is gone. */
function readNote(text: string): Running | undefined {
  try {
    const note = JSON.parse(text) as Running | null;
    return Number.isSafeInteger(note?.owner?.pid) ? note! : undefined;
  } catch { return undefined; }
}

async function leftBehind(): Promise<Array<Partial<Running> & { run: string }>> {
  const all = await Promise.all((await notedRuns(getDataDir())).map(async run => {
    try {
      const running = readNote(await fs.readFile(noteOf(getDataDir(), run), 'utf8'));
      return running && await isRuntimeProcessIdentityAlive(running.owner) ? [] : [{ ...running, run }];
    } catch (error) {
      log.warn('A note about an earlier FLUJO could not be read', { run, error });
      return [];
    }
  }));
  return all.flat();
}

async function begin(): Promise<void> {
  if (!hasLauncher() || !process.env[OWN_MARK]) process.env[OWN_MARK] = randomUUID();
  const left = await leftBehind();
  if (left.length && await endProgramsOf(left.map(({ run }) => run), left.map(({ group }) => group))) {
    await Promise.all(left.map(({ run }) => removeNote(getDataDir(), run)));
  }
  await fs.mkdir(notesFolder(getDataDir()), { recursive: true });
  await writeFileAtomic(noteOf(getDataDir(), ownRun()), JSON.stringify({
    owner: await getRuntimeProcessIdentity(), group: await groupOf(process.pid), port: process.env.PORT,
  } satisfies Running));
}

/** Before anything goes on or starts: ends what earlier FLUJOs left at work. */
export function beginOwnPrograms(): Promise<void> {
  return host.__flujoOwnPrograms ??= begin().catch(error => log.warn('Programs of a FLUJO that ended may still run; the next start looks again', error));
}

/** Everything of this FLUJO ended in the usual way. */
export const ownProgramsEnded = () => removeNote(getDataDir(), ownRun());
