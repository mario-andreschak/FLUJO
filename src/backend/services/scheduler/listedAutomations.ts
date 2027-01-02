// What the chat list has to know of each automation: whether it is to tell, and what its last run came to.
import isEqual from 'lodash/isEqual';
import { touchRunsInIndex } from '@/backend/execution/flow/conversationIndex';
import { isSwitchedOn, startsOften, tellOf, type AutomationTell, type PlannedExecution, type PlannedExecutionsFile, type RunRecord } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { withoutHelperNotes } from '@/shared/utils/helperResult';
import { plainLineOf } from '@/shared/utils/lineOf';
import { loadItem } from '@/utils/storage/backend';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { automationOfRuns, loadRunRecords } from './runHistory';

export interface ListedAutomation {
  tell: AutomationTell;
  isFrequent?: true;
  /** Since when nothing of it starts by itself. What its runs asked before that waits quietly until it goes on. */
  restsSince?: number;
  last?: { chat: string; answer?: string; hasTrouble?: true };
}

interface Listed {
  automations: Map<string, ListedAutomation>;
  /** The newest one that was saved while they were read. */
  file?: Partial<PlannedExecutionsFile>;
  /** When all of them were paused. */
  pausedAt?: number;
  /** Missing until they are read. */
  saved?: Map<string, PlannedExecution>;
  runs: Map<string, RunRecord[]>;
  loading?: Promise<void>;
}

const host = globalThis as typeof globalThis & { __flujoListedAutomations?: Map<string, Listed> };
const everyWorkspace = host.__flujoListedAutomations ??= followAutomations();

/** Something was not right, although the run may have come to an end. */
export const hasTrouble = ({ status, stalled, problemReports }: RunRecord): boolean =>
  status === 'error' || status === 'capped' || status === 'needs_approval' || stalled === true || Boolean(problemReports?.length);

function listed(execution: PlannedExecution, runs: readonly RunRecord[], pausedAt?: number): ListedAutomation {
  const last = runs.findLast(({ conversationId }) => conversationId);
  const answer = last && plainLineOf(withoutHelperNotes(last.outputText ?? ''));
  const restsSince = isSwitchedOn(execution) ? pausedAt : Date.parse(execution.updatedAt);
  return {
    tell: tellOf(execution),
    ...(restsSince === undefined ? {} : { restsSince }),
    ...(startsOften(execution.trigger, runs) ? { isFrequent: true } : {}),
    ...(last ? { last: { chat: last.conversationId, ...(answer ? { answer } : {}), ...(hasTrouble(last) ? { hasTrouble: true } : {}) } } : {}),
  };
}

/** Two runs are enough to know how often it starts. */
const newest = (runs: readonly RunRecord[]) => runs.filter(({ conversationId }) => conversationId).slice(-2);

function update({ automations, saved, runs, pausedAt }: Listed, id: string): void {
  const execution = saved?.get(id);
  const before = automations.get(id);
  const now = execution && listed(execution, runs.get(id) ?? [], pausedAt);
  if (isEqual(before, now)) return;
  if (now) automations.set(id, now);
  else automations.delete(id);
  touchRunsInIndex(id, before?.tell !== now?.tell || before?.restsSince !== now?.restsSince);
}

function keep(known: Listed, { executions = [], paused, pausedAt }: Partial<PlannedExecutionsFile>): void {
  known.file = { executions: [...executions], paused, pausedAt };
  known.pausedAt = paused ? Date.parse(pausedAt ?? '') || 0 : undefined;
  const ids = new Set([...known.saved?.keys() ?? [], ...executions.map(({ id }) => id)]);
  known.saved = new Map(executions.map(execution => [execution.id, execution]));
  ids.forEach(id => update(known, id));
}

function followAutomations(): Map<string, Listed> {
  const known = new Map<string, Listed>();
  onStoredChange(({ workspace, collection, value }) => {
    const listedHere = known.get(workspace);
    if (!listedHere) return;
    runWithWorkspace(workspace, () => {
      const automation = automationOfRuns(collection);
      if (automation !== undefined) {
        listedHere.runs.set(automation, newest((value as RunRecord[] | undefined) ?? []));
        update(listedHere, automation);
      } else if (collection === StorageKey.PLANNED_EXECUTIONS) {
        keep(listedHere, (value as PlannedExecutionsFile | undefined) ?? {});
      }
    });
  });
  return known;
}

async function readAll(known: Listed): Promise<void> {
  const file = await loadItem<Partial<PlannedExecutionsFile>>(StorageKey.PLANNED_EXECUTIONS, {});
  await Promise.all((file.executions ?? []).map(async ({ id }) => {
    const runs = await loadRunRecords(id);
    if (!known.runs.has(id)) known.runs.set(id, newest(runs));
  }));
  keep(known, known.file ?? file);
}

/** From here on what the list says of the automations is known without asking the disk again. */
export async function openListedAutomations(): Promise<void> {
  const workspace = getCurrentWorkspace();
  let known = everyWorkspace.get(workspace);
  if (!known) everyWorkspace.set(workspace, known = { automations: new Map(), runs: new Map() });
  await (known.loading ??= readAll(known).catch(error => {
    everyWorkspace.delete(workspace);
    throw error;
  }));
}

const knownHere = () => everyWorkspace.get(getCurrentWorkspace());

/** What `openListedAutomations` knows now. Missing for one that was deleted. */
export const listedAutomation = (id: string): ListedAutomation | undefined => knownHere()?.automations.get(id);

/** All of them, as they are saved. */
export const savedAutomations = (): PlannedExecution[] => [...knownHere()?.saved?.values() ?? []];

export const isAutomationGone = (id: string): boolean => knownHere()?.saved?.has(id) === false;
