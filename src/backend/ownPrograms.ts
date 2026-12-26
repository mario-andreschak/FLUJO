import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { groupOf, OWN_MARK } from '../../bin/process-tree.mjs';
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

interface Running {
  owner: RuntimeProcessIdentity;
  group?: number;
}

const host = globalThis as typeof globalThis & { __flujoOwnPrograms?: Promise<void> };
const notes = () => path.join(getDataDir(), 'running');
const noteOf = (run: string) => path.join(notes(), `${run}.json`);
const ownRun = () => process.env[OWN_MARK]!;

/** In a program of its own: on Windows it goes on when this FLUJO is gone. */
async function endProgramsOf(runs: string[], options: { groups: Array<number | undefined>; keeps?: number }): Promise<boolean> {
  const script = path.join(shippedMcpAppRoot(), 'bin', 'end-programs.mjs');
  const { code, output } = await runToEnd([process.execPath, script, JSON.stringify({ runs, ...options })], { cwd: getDataDir() });
  if (code !== 0) log.warn('Not every program of a FLUJO that ended could be ended', { output });
  return code === 0;
}

async function leftBehind(): Promise<Array<Partial<Running> & { run: string }>> {
  const files = (await fs.readdir(notes()).catch((): string[] => [])).filter(file => file.endsWith('.json'));
  const all = await Promise.all(files.map(async file => {
    const run = path.parse(file).name;
    try {
      const running = JSON.parse(await fs.readFile(path.join(notes(), file), 'utf8')) as Running;
      return await isRuntimeProcessIdentityAlive(running.owner) ? [] : [{ ...running, run }];
    } catch (error) {
      // A note that a power cut damaged belongs to a FLUJO that is gone.
      if (error instanceof SyntaxError) return [{ run }];
      log.warn('A note about an earlier FLUJO could not be read', { file, error });
      return [];
    }
  }));
  return all.flat();
}

async function begin(): Promise<void> {
  if (!hasLauncher() || !process.env[OWN_MARK]) process.env[OWN_MARK] = randomUUID();
  const left = await leftBehind();
  if (left.length && await endProgramsOf(left.map(({ run }) => run), { groups: left.map(({ group }) => group) })) {
    await Promise.all(left.map(({ run }) => fs.rm(noteOf(run), { force: true })));
  }
  await fs.mkdir(notes(), { recursive: true });
  await writeFileAtomic(noteOf(ownRun()), JSON.stringify({ owner: await getRuntimeProcessIdentity(), group: await groupOf(process.pid) } satisfies Running));
}

/** Before anything goes on or starts: ends what earlier FLUJOs left at work. */
export function beginOwnPrograms(): Promise<void> {
  return host.__flujoOwnPrograms ??= begin().catch(error => log.warn('Programs of a FLUJO that ended may still run; the next start looks again', error));
}

/** Everything of this FLUJO ended in the usual way. */
export const ownProgramsEnded = () => fs.rm(noteOf(ownRun()), { force: true }).catch(() => undefined);

/** Ends everything this FLUJO started at once. */
export async function endOwnPrograms(): Promise<void> {
  if (await endProgramsOf([ownRun()], { groups: [await groupOf(process.pid)], keeps: process.pid })) await ownProgramsEnded();
}
