import { AsyncLocalStorage } from 'node:async_hooks';
import {
  FLEET_KEPT_KINDS, type FleetCopyItem, type FleetInStepItem, type FleetInStepRequest, type FleetInStepResult, type FleetInStepResultItem,
  type FleetItemFingerprint, type FleetKeepInStepChange, type FleetKeepInStepView, type FleetKeptKind, type FleetLinkRecord, type FleetProblem,
} from '@/shared/types/fleet';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { isLocked } from '@/utils/encryption/lockGate';
import { onSaved } from '@/utils/storage/saveNotices';
import { DEFAULT_WORKSPACE, getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { onFleetActivity } from './activity';
import { fleetJson } from './client';
import { gatherCopy, ITEMS_PER_REQUEST, linkForCopy, RECEIVE_TIMEOUT_MS } from './copy';
import { COPYABLE_SETTINGS } from './copyRules';
import { noteDescriptionChanged } from './describeFreshness';
import { FleetError, PASSING_PROBLEMS, problemFrom } from './errors';
import { recordFleetEvent, subscribeFleetEvents } from './events';
import { linkedMachineAtWork } from './fleetCaller';
import { belongsToItsMachine, fingerprintOf, itemKey, listItems, type KeptItem } from './inStepItems';
import { changeInStep, changeKept, findKept, readInStep, type ItemRecord, type KeptMachine } from './inStepStore';
import { getLink, linkName } from './links';
import { describeManaged } from './machines';
import { forgetMachineChanges } from './machineChanges';
import { ASLEEP } from './overview';
import { isAway } from './reachReports';
import { receivePath } from './routes';
import { installState } from './store';

/**
 * "Keep up to date there" (docs/features/fleet.md, "Keeping a machine in step", #1892): what the person changes here
 * goes to a linked machine a moment later. It is a copy that repeats itself in one direction, not a merge: the other
 * machine replaces only what it got from here before (receiveInStep.ts), and nothing is deleted there. Every pass
 * compares what is here now with what last went over, so any number of saves, restarts or days away end in one copy
 * of the newest state.
 *
 * It never wakes a machine: one that sleeps or cannot be reached gets everything once it is back.
 */

const log = createLogger('backend/services/fleet/keepInStep');

const AFTER_SAVE_MS = 10_000;
const BACK_AGAIN_MS = 2_000;
const FIRST_AWAY_RETRY_MS = 60_000;
const LONGEST_AWAY_RETRY_MS = 10 * 60_000;
const OPEN_RETRY_MS = 60 * 60_000;

const KIND_SAVED_AS: ReadonlyMap<string, FleetKeptKind> = new Map<string, FleetKeptKind>([
  [StorageKey.MODELS, 'model'], [StorageKey.MCP_SERVERS, 'mcp-server'], [StorageKey.FLOWS, 'flow'],
  ...COPYABLE_SETTINGS.map((key): [string, FleetKeptKind] => [key, 'setting']),
]);

const ENGLISH_KIND: Record<FleetKeptKind, string> = {
  model: 'the AI model', 'mcp-server': 'the app', flow: 'the agent', setting: 'the setting',
};

interface Runner {
  timer?: ReturnType<typeof setTimeout>;
  dueAt: number;
  passes: number;
  chain: Promise<void>;
  /** Tries in a row that found the machine asleep or away. */
  awayTries: number;
}

interface KeeperState {
  runners: Map<string, Runner>;
  unsubscribe: Array<() => void>;
  /** Runs work outside the request or run that caused it. */
  outside?: ReturnType<typeof AsyncLocalStorage.snapshot>;
}

const shared = (): KeeperState => installState<KeeperState>('keep-in-step', () => ({ runners: new Map(), unsubscribe: [] }));

function runnerOf(workspace: string, machineId: string): Runner {
  const { runners } = shared();
  const key = `${workspace} ${machineId}`;
  const runner = runners.get(key) ?? { dueAt: 0, passes: 0, chain: Promise.resolve(), awayTries: 0 };
  runners.set(key, runner);
  return runner;
}

/** Plans a pass; one that is planned earlier already covers it. */
function passIn(workspace: string, machineId: string, delayMs: number): void {
  const state = shared();
  const runner = runnerOf(workspace, machineId);
  const dueAt = Date.now() + delayMs;
  if (runner.timer && runner.dueAt <= dueAt) return;
  clearTimeout(runner.timer);
  runner.dueAt = dueAt;
  const plan = () => {
    runner.timer = setTimeout(() => {
      runner.timer = undefined;
      void keepInStepNow(workspace, machineId);
    }, delayMs);
    runner.timer.unref?.();
  };
  if (state.outside) state.outside(plan);
  else plan();
}

/** One pass now, after one that is running. Never rejects. */
export function keepInStepNow(workspace: string, machineId: string): Promise<void> {
  const runner = runnerOf(workspace, machineId);
  runner.passes += 1;
  runner.chain = runner.chain.then(async () => {
    try {
      const again = await runWithWorkspace(workspace, () => pass(workspace, machineId, runner));
      if (again !== null) passIn(workspace, machineId, again);
    } catch (error) {
      log.warn(`Could not keep ${machineId} in step; trying again later`, error);
      passIn(workspace, machineId, OPEN_RETRY_MS);
    } finally {
      runner.passes -= 1;
    }
  });
  return runner.chain;
}

// ---------- What differs ----------

interface Compared {
  item: KeptItem;
  mine: FleetItemFingerprint;
  record?: ItemRecord;
  /** The other machine does not have this state. */
  differs: boolean;
  /** This very state was not taken there, and nobody asked to replace it. */
  held: boolean;
}

const equal = (a: FleetItemFingerprint | undefined, b: FleetItemFingerprint) => a?.content === b.content && a.keys === b.keys;

async function compare(kept: KeptMachine, salt: string): Promise<Compared[]> {
  const items = (await Promise.all(kept.kinds.map(listItems))).flat();
  return Promise.all(items.map(async item => {
    const mine = await fingerprintOf(item, kept.withKeys, salt).catch(() => fingerprintOf(item, false, salt));
    const record = kept.items[itemKey(item.item)];
    const open = record?.open;
    return {
      item, mine, record,
      differs: record?.here?.content !== mine.content || (kept.withKeys && record.here.keys !== mine.keys),
      held: Boolean(open && equal(open.mine, mine) && !record?.replace),
    };
  }));
}

const isWaiting = (entry: Compared) => !entry.held && (entry.differs || Boolean(entry.record?.replace));

function isDue(entry: Compared, now: number): boolean {
  return entry.held ? now - entry.record!.open!.at >= OPEN_RETRY_MS : isWaiting(entry);
}

// ---------- One pass ----------

interface Pass {
  kept: KeptMachine;
  salt: string;
  link: FleetLinkRecord;
  name: string;
  due: Compared[];
}

/** Sends what differs. Answers in how many ms it should be tried again, or null when nothing is left to do. */
async function pass(workspace: string, machineId: string, runner: Runner): Promise<number | null> {
  const file = await readInStep();
  const { salt } = file;
  const kept = findKept(file, workspace, machineId);
  if (!kept || kept.kinds.length === 0) return null;
  const known = await getLink(machineId);
  if (!known) {
    await forgetKept(machineId);
    return null;
  }
  if (await isLocked()) return FIRST_AWAY_RETRY_MS;
  const compared = await compare(kept, salt);
  const due = compared.filter(entry => isDue(entry, Date.now()));
  if (due.length === 0) {
    runner.awayTries = 0;
    if (kept.problem) await changeKept(workspace, machineId, current => { delete current.problem; });
    return nextRetry(compared);
  }
  try {
    const { link, name } = await linkForCopy(machineId, kept.withKeys);
    if (link.managed && ASLEEP.has((await describeManaged(link)).state ?? 'unknown')) return awayRetry(runner);
    const failure = await send({ kept, salt, link, name, due });
    if (failure) throw failure;
    runner.awayTries = 0;
    if (kept.problem) await changeKept(workspace, machineId, current => { delete current.problem; });
    return OPEN_RETRY_MS;
  } catch (error) {
    const problem = problemFrom(error);
    const passing = PASSING_PROBLEMS.has(problem.code);
    if (!passing && kept.problem?.message !== problem.message) {
      recordFleetEvent({ kind: 'problem', machineId, problem, text: `${linkName(known)} is not kept up to date: ${problem.message}` });
    }
    await changeKept(workspace, machineId, current => { current.problem = problem; });
    return passing ? awayRetry(runner) : OPEN_RETRY_MS;
  }
}

function awayRetry(runner: Runner): number {
  runner.awayTries += 1;
  return Math.min(LONGEST_AWAY_RETRY_MS, FIRST_AWAY_RETRY_MS * 2 ** (runner.awayTries - 1));
}

function nextRetry(compared: Compared[]): number | null {
  const open = compared.filter(entry => entry.held).map(entry => entry.record!.open!.at + OPEN_RETRY_MS);
  return open.length > 0 ? Math.max(0, Math.min(...open) - Date.now()) : null;
}

/** An older FLUJO knows no such call, and answers as if the link did not allow it. */
function inOwnWords(error: unknown, name: string): FleetError {
  const problem = problemFrom(error);
  const unknownThere = (problem.code === 'PEER_REFUSED' && problem.detail?.startsWith('404'))
    || (problem.code === 'SCOPE_DENIED' && problem.detail?.includes('"impersonate"'));
  return unknownThere
    ? FleetError.of('VERSION_MISMATCH', `${name} runs an older FLUJO that cannot be kept up to date yet.`, { action: `Update FLUJO on ${name}.` })
    : new FleetError(problem);
}

/** Sends what is due, writes down what each item came to, and answers why a part of it did not get there. */
async function send({ kept, salt, link, name, due }: Pass): Promise<FleetError | undefined> {
  const wanted = new Map(due.map(entry => [itemKey(entry.item.item), entry]));
  const gathered = await gatherCopy({ items: due.map(entry => entry.item.item), withSecrets: kept.withKeys });
  const mine = new Map<string, FleetItemFingerprint>();
  const items: FleetInStepItem[] = [];
  for (const transfer of gathered.items) {
    const key = itemKey(transfer.item);
    const entry = wanted.get(key);
    const item = { ...transfer, kind: transfer.item.kind } as unknown as KeptItem;
    if (!entry && (transfer.item.kind === 'login' || kept.kinds.includes(item.kind) || kept.items[key] || belongsToItsMachine(item))) continue;
    const now = await fingerprintOf(item, kept.withKeys, salt);
    mine.set(key, now);
    items.push({
      ...transfer,
      ...(kept.workspace === DEFAULT_WORKSPACE ? { mine: now } : {}),
      ...(entry ? {} : { onlyIfMissing: true }),
      ...(entry?.record?.there ? { theirs: entry.record.there } : {}),
      ...(entry?.record?.replace ? { replace: true } : {}),
    });
  }
  const results: FleetInStepResultItem[] = gathered.failures.filter(failure => wanted.has(itemKey(failure.item)));
  let failure: FleetError | undefined;
  for (const carriesKeys of [true, false]) {
    const part = items.filter(item => item.carriesSecrets === carriesKeys);
    for (let from = 0; from < part.length; from += ITEMS_PER_REQUEST) {
      const request: FleetInStepRequest = { withSecrets: kept.withKeys, items: part.slice(from, from + ITEMS_PER_REQUEST) };
      try {
        const answer = await fleetJson<FleetInStepResult>(link.machineId, receivePath(carriesKeys, true), {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
          timeoutMs: RECEIVE_TIMEOUT_MS, background: true,
        });
        results.push(...answer.results);
      } catch (error) {
        failure ??= inOwnWords(error, name);
      }
    }
  }
  await writeDown(kept, link, name, wanted, mine, results);
  return failure;
}

async function writeDown(
  kept: KeptMachine, link: FleetLinkRecord, name: string, wanted: Map<string, Compared>, mine: Map<string, FleetItemFingerprint>,
  results: FleetInStepResultItem[],
): Promise<void> {
  if (results.length === 0) return;
  const now = Date.now();
  const byKey = new Map(results.map(result => [itemKey(result.item), result]));
  /** The changed thing itself, for one an agent of it needs. */
  const askedFor = (result: FleetInStepResultItem): string => {
    let key = itemKey(result.item);
    let step: FleetInStepResultItem | undefined = result;
    while (!wanted.has(key) && step?.neededBy) {
      key = itemKey(step.neededBy);
      step = byKey.get(key);
    }
    return key;
  };
  const problems = results.filter(result => result.problem && !(result.now && result.ok));
  await changeKept(kept.workspace, kept.machineId, current => {
    for (const result of results) {
      const key = itemKey(result.item);
      const sent = mine.get(key) ?? wanted.get(key)?.mine;
      if (!sent) continue;
      if (result.now) current.items[key] = { here: sent, there: result.now };
      else if (result.leftAlone) current.items[key] = { ...withoutRequest(current.items[key]), open: { mine: sent, at: now, leftAlone: result.leftAlone } };
      else if (result.ok) current.items[key] = {};
    }
    for (const result of problems) {
      const key = askedFor(result);
      const sent = mine.get(key) ?? wanted.get(key)?.mine;
      if (sent && !result.now) current.items[key] = { ...withoutRequest(current.items[key]), open: { mine: sent, at: now, problem: result.problem } };
    }
  });
  const stored = results.filter(result => result.stored);
  if (stored.length > 0) noteDescriptionChanged(link.machineId);
  tell(link, name, 'sent', stored);
  tell(link, name, 'left-alone', results.filter(result => {
    const before = wanted.get(itemKey(result.item));
    return result.leftAlone && !(before?.held && before.record?.open?.leftAlone === result.leftAlone);
  }));
  for (const { item, name: itemName, problem } of problems) {
    if (kept.items[itemKey(item)]?.open?.problem?.message === problem!.message) continue;
    recordFleetEvent({
      kind: 'problem', machineId: link.machineId, problem, text: `${name}: ${ENGLISH_KIND[item.kind as FleetKeptKind]} "${itemName}": ${problem!.message}`,
    });
  }
}

function withoutRequest(record: ItemRecord | undefined): ItemRecord {
  const { replace: _replace, ...rest } = record ?? {};
  return rest;
}

function tell(link: FleetLinkRecord, name: string, outcome: 'sent' | 'left-alone', results: FleetInStepResultItem[]): void {
  if (results.length === 0) return;
  const only = results.length === 1 ? { kind: results[0].item.kind as FleetKeptKind, name: results[0].name ?? results[0].item.id } : undefined;
  const what = only ? `${ENGLISH_KIND[only.kind]} "${only.name}"` : `${results.length} things`;
  recordFleetEvent({
    kind: 'in-step', machineId: link.machineId, inStep: { outcome, count: results.length, ...(only ? { only } : {}) },
    text: outcome === 'sent' ? `Brought ${what} up to date on ${name}.` : `Did not replace ${what} on ${name}: it is different there.`,
  });
}

// ---------- What sets a pass going ----------

async function machineIsBack(machineId: string): Promise<void> {
  for (const kept of (await readInStep()).kept) if (kept.machineId === machineId) passIn(kept.workspace, machineId, BACK_AGAIN_MS);
}

async function somethingSaved(name: string, workspace: string): Promise<void> {
  const kind = KIND_SAVED_AS.get(name);
  if (!kind) return;
  for (const kept of (await readInStep()).kept) {
    if (kept.workspace === workspace && kept.kinds.includes(kind)) passIn(workspace, kept.machineId, AFTER_SAVE_MS);
  }
  if (kind === 'setting' && !linkedMachineAtWork()) await forgetMachineChanges('setting', [name]);
}

async function forgetKept(machineId: string): Promise<void> {
  if (!(await readInStep()).kept.some(kept => kept.machineId === machineId)) return;
  await changeInStep(file => { file.kept = file.kept.filter(kept => kept.machineId !== machineId); });
}

/** A workspace has a new name, or is gone (`to` null). Never throws: that change itself is already done. */
export async function keptWorkspaceMoved(from: string, to: string | null): Promise<void> {
  await moveKept(from, to).catch(error => log.warn(`Could not follow the workspace ${from} to its new name`, error));
}

async function moveKept(from: string, to: string | null): Promise<void> {
  const moved = (await readInStep()).kept.filter(kept => kept.workspace === from);
  if (moved.length === 0) return;
  await changeInStep(file => {
    file.kept = file.kept.flatMap(kept => kept.workspace !== from ? [kept] : to === null ? [] : [{ ...kept, workspace: to }]);
  });
  if (to !== null) for (const kept of moved) passIn(to, kept.machineId, AFTER_SAVE_MS);
}

const quietly = (work: Promise<void>): void => { void work.catch(error => log.warn('Could not follow a change for the machines kept in step', error)); };

/** Compares everything once, then follows every save. Starting it again does nothing. */
export function startKeepingInStep(): void {
  const state = shared();
  if (state.unsubscribe.length > 0) return;
  state.outside = AsyncLocalStorage.snapshot();
  state.unsubscribe = [
    onSaved((name, workspace) => quietly(somethingSaved(name, workspace))),
    subscribeFleetEvents(event => {
      if (!event.machineId) return;
      if (event.kind === 'machine.unlinked') quietly(forgetKept(event.machineId));
      if (event.kind === 'machine.linked' || event.kind === 'machine.reachable' || event.kind === 'machine.state') quietly(machineIsBack(event.machineId));
    }),
    onFleetActivity(machineId => {
      for (const [key, runner] of shared().runners) {
        const [workspace, kept] = key.split(' ');
        if (kept === machineId && runner.awayTries > 0) passIn(workspace, machineId, BACK_AGAIN_MS);
      }
    }),
  ];
  quietly(readInStep().then(file => { for (const kept of file.kept) passIn(kept.workspace, kept.machineId, AFTER_SAVE_MS); }));
}

export function stopKeepingInStep(): void {
  const state = shared();
  for (const unsubscribe of state.unsubscribe.splice(0)) unsubscribe();
  for (const runner of state.runners.values()) clearTimeout(runner.timer);
  state.runners.clear();
}

// ---------- The Fleet page ----------

/** What of the current workspace is kept in step with `machineId`. */
export async function keepInStepView(machineId: string): Promise<FleetKeepInStepView> {
  const workspace = getCurrentWorkspace();
  const link = await getLink(machineId);
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { action: 'Link it on the Fleet page first.' });
  const file = await readInStep();
  const kept = findKept(file, workspace, machineId);
  if (!kept || kept.kinds.length === 0) return { kinds: [], withKeys: kept?.withKeys ?? false, working: false, waiting: 0, away: false, leftAlone: [], failed: [] };
  const compared = await compare(kept, file.salt);
  const runner = runnerOf(workspace, machineId);
  const held = compared.filter(entry => entry.held);
  const waiting = compared.filter(isWaiting).length;
  const away = waiting > 0 && (isAway(link) || (runner.awayTries > 0 && !kept.problem));
  return {
    kinds: kept.kinds, withKeys: kept.withKeys, waiting, away,
    working: runner.passes > 0 || (runner.timer !== undefined && runner.dueAt - Date.now() <= AFTER_SAVE_MS),
    leftAlone: held.flatMap(({ item, record }) => record?.open?.leftAlone ? [{ item: item.item, name: item.name, why: record.open.leftAlone }] : []),
    failed: held.flatMap(({ item, record }) => record?.open?.problem ? [{ item: item.item, name: item.name, problem: record.open.problem }] : []),
    ...(kept.problem && !away ? { problem: kept.problem } : {}),
  };
}

function readChange(body: Record<string, unknown>): FleetKeepInStepChange {
  const { kinds, withKeys, replace } = body as FleetKeepInStepChange;
  const validItem = (item: FleetCopyItem | null) => typeof item?.id === 'string' && (FLEET_KEPT_KINDS as readonly string[]).includes(item.kind);
  if ((kinds !== undefined && !(Array.isArray(kinds) && kinds.every(kind => FLEET_KEPT_KINDS.includes(kind))))
      || (withKeys !== undefined && typeof withKeys !== 'boolean')
      || (replace !== undefined && !(Array.isArray(replace) && replace.every(validItem)))) {
    throw FleetError.of('INVALID_REQUEST', 'This choice of what to keep up to date is not complete.', {
      action: `"kinds" is a list of ${FLEET_KEPT_KINDS.join(', ')}; "withKeys" is true or false; "replace" is a list of items.`,
    });
  }
  return { ...(kinds ? { kinds: FLEET_KEPT_KINDS.filter(kind => kinds.includes(kind)) } : {}), ...(withKeys === undefined ? {} : { withKeys }), ...(replace ? { replace } : {}) };
}

/** The person switched something on or off, or wants things replaced there. What is new goes over at once. */
export async function changeKeepInStep(machineId: string, body: Record<string, unknown>): Promise<FleetKeepInStepView> {
  const change = readChange(body);
  const workspace = getCurrentWorkspace();
  if (change.kinds?.length || change.withKeys || change.replace?.length) await linkForCopy(machineId, change.withKeys === true);
  await changeInStep(file => {
    let kept = findKept(file, workspace, machineId);
    if (!kept) file.kept.push(kept = { workspace, machineId, kinds: [], withKeys: false, items: {} });
    if (change.kinds) kept.kinds = change.kinds;
    if (change.withKeys !== undefined) kept.withKeys = change.withKeys;
    for (const item of change.replace ?? []) {
      const record = kept.items[itemKey(item)];
      if (record?.open) record.replace = true;
    }
    delete kept.problem;
  });
  passIn(workspace, machineId, 0);
  return keepInStepView(machineId);
}
