import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { HarnessCandidate, HarnessProbe, HarnessRun, HarnessRunPage, HarnessRunRow } from '@/shared/types/harness';
import {
  assertSafeCollectionId, deleteCollectionItem, listCollectionItemIds, loadCollectionItem, saveCollectionItem,
} from '@/utils/storage/backend';
import { readPackedJson, writePackedJson } from '@/utils/storage/packedPages';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { isNotThere } from '@/utils/transientFileRetry';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/harness/runStore');

/**
 * A test at work is a folder of packed files: what never changes (`fixed`), how far it is (`state`) and one file for
 * every answer, so that a step writes only its own answer however many examples there are. A finished test is one packed
 * file. Records of FLUJO 3.51 and before are plain items of `harness-experiments`; they are packed when they change.
 */
const LEGACY = 'harness-experiments';
const LIST = 'harness-run-list';
const FIXED = ['input', 'runtime', 'runtimeVariants', 'caseInvocations', 'casePersonaToolPolicies', 'caseMessages', 'caseInputs',
  'toolReplays', 'resourceSnapshots'] as const satisfies ReadonlyArray<keyof HarnessRun>;
type Fixed = Pick<HarnessRun, typeof FIXED[number]>;
type State = Omit<HarnessRun, keyof Fixed | 'candidates'> & { candidates: Array<Omit<HarnessCandidate, 'probes'> & { probes: number }> };

const evidenceDir = () => path.join(getWorkspaceDataDir(), 'db', 'harness-evidence');
const openDir = (id: string) => path.join(evidenceDir(), id);
const finishedFile = (id: string) => path.join(evidenceDir(), `${id}.json.gz`);
const probeFile = (id: string, candidate: number, probe: number) => path.join(openDir(id), `answer-${candidate}-${probe}.json.gz`);

const savedProbes = new WeakSet<HarnessProbe>();
const savedDocuments = new WeakMap<HarnessRun, number>();
const documentCount = (run: HarnessRun) => Object.keys(run.resourceSnapshots ?? {}).length;

async function removeOpen(id: string) {
  await withWorkspaceMutation(() => fs.rm(openDir(id), { recursive: true, force: true }));
}

async function readOpen(id: string): Promise<HarnessRun | null> {
  const state = await readPackedJson(path.join(openDir(id), 'state.json.gz')) as State | undefined;
  const fixed = state && await readPackedJson(path.join(openDir(id), 'fixed.json.gz')) as Fixed | undefined;
  if (!state || !fixed) return null;
  const candidates = await Promise.all(state.candidates.map(async (candidate, index) => {
    const probes: HarnessProbe[] = [];
    for (let number = 0; number < candidate.probes; number++) {
      const probe = await readPackedJson(probeFile(id, index, number)) as HarnessProbe | undefined;
      if (!probe) break;
      savedProbes.add(probe);
      probes.push(probe);
    }
    return { ...candidate, probes };
  }));
  const run: HarnessRun = { ...state, ...fixed, candidates };
  savedDocuments.set(run, documentCount(run));
  return run;
}

export async function loadHarnessRun(id: string): Promise<HarnessRun | null> {
  assertSafeCollectionId(id);
  // Both are there when FLUJO ended while a test was being finished, or when a finished one goes on.
  const [open, finished] = await Promise.all([readOpen(id), readPackedJson(finishedFile(id)) as Promise<HarnessRun | undefined>]);
  const run = finished && finished.updatedAt > (open?.updatedAt ?? 0) ? finished : open ?? await loadCollectionItem<HarnessRun | null>(LEGACY, id, null);
  return run && { ...run, input: { ...run.input, realTools: run.input.realTools ?? [], realReads: run.input.realReads ?? true } };
}

/** Only how far a test is, for a driver that already has the rest in memory. */
export async function harnessRunChangedAt(id: string): Promise<number | undefined> {
  return (await readPackedJson(path.join(openDir(id), 'state.json.gz')) as State | undefined)?.updatedAt;
}

const listId = (run: Pick<HarnessRun, 'id' | 'createdAt'>) => `${String(run.createdAt).padStart(15, '0')}-${run.id}`;

export async function saveHarnessRun(run: HarnessRun): Promise<void> {
  assertSafeCollectionId(run.id);
  run.updatedAt = Math.max(Date.now(), run.updatedAt + 1);
  if (run.status === 'pending') {
    if (savedDocuments.get(run) !== documentCount(run)) {
      await writePackedJson(path.join(openDir(run.id), 'fixed.json.gz'), Object.fromEntries(FIXED.map(key => [key, run[key]])));
      savedDocuments.set(run, documentCount(run));
    }
    for (const [index, candidate] of run.candidates.entries()) {
      for (const [number, probe] of candidate.probes.entries()) {
        if (savedProbes.has(probe)) continue;
        await writePackedJson(probeFile(run.id, index, number), probe);
        savedProbes.add(probe);
      }
    }
    const rest = Object.entries(run).filter(([key]) => !(FIXED as readonly string[]).includes(key));
    const candidates = run.candidates.map(candidate => ({ ...candidate, probes: candidate.probes.length }));
    await writePackedJson(path.join(openDir(run.id), 'state.json.gz'), { ...Object.fromEntries(rest), candidates });
  } else {
    await writePackedJson(finishedFile(run.id), run);
  }
  await deleteCollectionItem(LEGACY, run.id);
  const row: HarnessRunRow = { id: run.id, name: run.input.name, status: run.status, paused: run.paused, waiting: run.waiting,
    createdAt: run.createdAt, profileId: run.profileId, lessonScope: run.lessonScope, origin: run.origin, eligible: run.decision?.eligible === true,
    used: Boolean(run.promotedPromptHash) };
  await saveCollectionItem(LIST, listId(run), row);
  // Goes last: as long as it is there, the next start of FLUJO looks at the test and at its row again.
  if (run.status !== 'pending') await removeOpen(run.id);
}

/** Works without the test being readable. The row goes last, so that a deletion that was cut off can be repeated. */
export async function deleteHarnessRunFiles(id: string, row?: Pick<HarnessRun, 'id' | 'createdAt'>): Promise<void> {
  await removeOpen(id);
  await withWorkspaceMutation(() => fs.rm(finishedFile(id), { force: true }));
  await deleteCollectionItem(LEGACY, id);
  if (row) await deleteCollectionItem(LIST, listId(row));
}

export async function findHarnessRunRow(id: string): Promise<HarnessRunRow | null> {
  const row = (await listCollectionItemIds(LIST)).find(item => item.endsWith(`-${id}`));
  return row === undefined ? null : loadCollectionItem<HarnessRunRow | null>(LIST, row, null);
}

/** Tests that are not finished, also the ones a person paused. */
export async function openHarnessRunIds(): Promise<string[]> {
  try {
    const entries = await fs.readdir(evidenceDir(), { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch (error) {
    if (isNotThere(error)) return [];
    throw error;
  }
}

const PAGE = 30;

/** Newest first. `cursor` is the `next` of the page before. */
export async function listHarnessRunRows(options: { cursor?: string; profileId?: string; limit?: number } = {}): Promise<HarnessRunPage> {
  const limit = options.limit ?? PAGE;
  const ids = (await listCollectionItemIds(LIST)).reverse();
  const runs: HarnessRunRow[] = [];
  let last: string | undefined;
  for (const id of ids) {
    if (options.cursor !== undefined && id >= options.cursor) continue;
    const row = await loadCollectionItem<HarnessRunRow | null>(LIST, id, null);
    if (!row || (options.profileId !== undefined && row.profileId !== options.profileId)) continue;
    if (runs.length === limit) return { runs, next: last! };
    runs.push(row);
    last = id;
  }
  return { runs, next: null };
}

/** Tests of FLUJO 3.51 and before come into the list once. A damaged record is left out and never stops the others. */
export async function listOlderHarnessRuns(onRun: (run: HarnessRun) => Promise<void>): Promise<void> {
  for (const id of await listCollectionItemIds(LEGACY)) {
    const run = await loadHarnessRun(id).catch(() => null);
    if (run?.id !== id || !run.input?.cases || !run.candidates) {
      log.warn('A saved test cannot be read and is left out of the list', { id });
      continue;
    }
    await onRun(run);
    // It stopped when its page was closed, perhaps long ago. It goes on when the person asks for it.
    if (run.status === 'pending' && run.origin !== 'automatic') run.paused = 'person';
    await saveHarnessRun(run);
  }
}
