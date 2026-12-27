import {
  KEPT_AS, type FleetInStepItem, type FleetInStepRequest, type FleetInStepResult, type FleetInStepResultItem, type FleetItemFingerprint,
  type FleetKeptKind, type FleetLinkRecord,
} from '@/shared/types/fleet';
import { DEFAULT_WORKSPACE } from '@/utils/workspace';
import { fleetJson } from './client';
import { gatherCopy, ITEMS_PER_REQUEST, RECEIVE_TIMEOUT_MS } from './copy';
import { noteDescriptionChanged } from './describeFreshness';
import { FleetError, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { belongsToItsMachine, fingerprintOf, isKeptKind, listItems, type KeptItem } from './inStepItems';
import { changeInStep, changeKept, findKept, itemKey, receivedFrom, type ItemRecord, type KeptMachine } from './inStepStore';
import { ENGLISH_KIND } from './machineChanges';
import { receivePath } from './routes';

/** What of this FLUJO a machine kept in step does not have yet, and sending it there (#1892). keepInStep.ts says when. */

/** What failed or was left alone there is asked again after this long. */
export const OPEN_RETRY_MS = 60 * 60_000;

export interface Compared {
  item: KeptItem;
  mine: FleetItemFingerprint;
  record?: ItemRecord;
  /** The other machine does not have this state. */
  differs: boolean;
  /** This very state was not taken there, and nobody asked to replace it since. */
  held: boolean;
}

const equal = (a: FleetItemFingerprint | undefined, b: FleetItemFingerprint) => a?.content === b.content && a.keys === b.keys;

export async function compare(kept: KeptMachine, salt: string): Promise<Compared[]> {
  const items = (await Promise.all(kept.kinds.map(listItems))).flat();
  return Promise.all(items.map(async item => {
    const mine = await fingerprintOf(item, kept.withKeys, salt).catch(() => fingerprintOf(item, false, salt));
    const record = kept.items[itemKey(item.item)];
    const open = record?.open;
    return {
      item, mine, record,
      differs: record?.here?.content !== mine.content || (kept.withKeys && record.here.keys !== mine.keys),
      held: Boolean(open && equal(open.mine, mine) && !(record?.replace && open.leftAlone)),
    };
  }));
}

export const isWaiting = (entry: Compared) => !entry.held && (entry.differs || Boolean(entry.record?.replace));

export function isDue(entry: Compared, now: number): boolean {
  return entry.held ? now - entry.record!.open!.at >= OPEN_RETRY_MS : isWaiting(entry);
}

/** In how many ms something held is asked again, or null when nothing is. */
export function nextRetry(compared: Compared[]): number | null {
  const open = compared.filter(entry => entry.held).map(entry => entry.record!.open!.at + OPEN_RETRY_MS);
  return open.length > 0 ? Math.max(0, Math.min(...open) - Date.now()) : null;
}

export interface Pass {
  kept: KeptMachine;
  salt: string;
  link: FleetLinkRecord;
  name: string;
  due: Compared[];
}

/** An older FLUJO knows no such call, and answers as if the link did not allow it. */
function inOwnWords(error: unknown, name: string): FleetError {
  const problem = problemFrom(error);
  const unknownThere = (problem.code === 'PEER_REFUSED' && problem.detail?.startsWith('404'))
    || (problem.code === 'SCOPE_DENIED' && problem.detail?.includes('"impersonate"'));
  return unknownThere
    ? FleetError.of('VERSION_MISMATCH', `${name} runs an older FLUJO that cannot be kept up to date yet.`, { action: `Update FLUJO on ${name}.`, refusal: { code: 'older-flujo-in-step', values: { name } } })
    : new FleetError(problem);
}

/** Sends what is due, writes down what each item came to, and answers why a part of it did not get there. */
export async function send({ kept, salt, link, name, due }: Pass): Promise<FleetError | undefined> {
  const wanted = new Map(due.map(entry => [itemKey(entry.item.item), entry]));
  const gathered = await gatherCopy({ items: due.map(entry => entry.item.item), withSecrets: kept.withKeys });
  const mine = new Map<string, FleetItemFingerprint>();
  const items: FleetInStepItem[] = [];
  for (const transfer of gathered.items) {
    const key = itemKey(transfer.item);
    const entry = wanted.get(key);
    if (!isKeptKind(transfer.item.kind)) continue;
    const item = { kind: transfer.item.kind, data: transfer.data };
    const record = kept.items[key];
    if (!entry && (kept.kinds.includes(item.kind) || (record && !record.formerly) || belongsToItsMachine(item))) continue;
    const now = await fingerprintOf(item, kept.withKeys, salt);
    mine.set(key, now);
    items.push({
      ...transfer,
      carriesSecrets: kept.withKeys && (item.kind === 'model' || item.kind === 'mcp-server'),
      ...(kept.workspace === DEFAULT_WORKSPACE ? { mine: now } : {}),
      ...(entry ? {} : { onlyIfMissing: true }),
      ...(record?.there ? { theirs: record.there } : {}),
      ...(entry && record?.replace ? { replace: record.replace } : {}),
      ...(record?.formerly ? { formerly: record.formerly } : {}),
    });
  }
  items.sort((a, b) => Number(Boolean(b.formerly)) - Number(Boolean(a.formerly)));
  const results: FleetInStepResultItem[] = gathered.failures.filter(failure => wanted.has(itemKey(failure.item)));
  if (items.some(({ item }) => kept.items[itemKey(item)]?.here)) {
    await changeKept(kept.workspace, kept.machineId, current => {
      for (const { item } of items) delete current.items[itemKey(item)]?.here;
    });
  }
  let failure: FleetError | undefined;
  for (const carriesKeys of [true, false]) {
    const part = items.filter(item => item.carriesSecrets === carriesKeys);
    for (let from = 0; from < part.length; from += ITEMS_PER_REQUEST) {
      const request: FleetInStepRequest = {
        workspace: kept.workspace, withSecrets: kept.withKeys, items: part.slice(from, from + ITEMS_PER_REQUEST),
      };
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
  /** An item that was not taken is still as it was before the call. */
  const answered = (current: KeptMachine, key: string): ItemRecord => ({ here: wanted.get(key)?.record?.here, ...current.items[key] });
  const problems = results.filter(result => result.problem && !(result.now && result.ok));
  await changeInStep(file => {
    const current = findKept(file, kept.workspace, kept.machineId);
    if (!current) return;
    const receipts = kept.workspace === DEFAULT_WORKSPACE ? receivedFrom(file, kept.machineId, DEFAULT_WORKSPACE) : {};
    for (const result of results) {
      const key = itemKey(result.item);
      const sent = mine.get(key) ?? wanted.get(key)?.mine;
      if (!sent) continue;
      if (result.now) {
        current.items[key] = { here: sent, there: result.now };
        if (receipts[key]) receipts[key] = { left: sent };
      }
      else if (result.leftAlone) current.items[key] = { ...withoutRequest(answered(current, key)), open: { mine: sent, at: now, leftAlone: result.leftAlone } };
      else if (result.ok) current.items[key] = {};
    }
    for (const result of problems) {
      const key = askedFor(result);
      const sent = mine.get(key) ?? wanted.get(key)?.mine;
      if (sent && !result.now) current.items[key] = { ...answered(current, key), open: { mine: sent, at: now, problem: result.problem } };
    }
  });
  const stored = results.filter(result => result.stored);
  if (stored.length > 0) noteDescriptionChanged(link.machineId);
  tell(link, name, 'sent', stored);
  tell(link, name, 'left-alone', results.filter(result => {
    const before = wanted.get(itemKey(result.item));
    return result.leftAlone && !(before?.held && before.record?.open?.leftAlone === result.leftAlone);
  }));
  for (const result of problems) {
    const { item, name: itemName, problem } = result;
    if (kept.items[askedFor(result)]?.open?.problem?.message === problem!.message) continue;
    recordFleetEvent({
      kind: 'problem', machineId: link.machineId, problem, text: `${name}: ${ENGLISH_KIND[KEPT_AS[item.kind as FleetKeptKind]]} "${itemName}": ${problem!.message}`,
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
  const what = only ? `${ENGLISH_KIND[KEPT_AS[only.kind]]} "${only.name}"` : `${results.length} things`;
  recordFleetEvent({
    kind: 'in-step', machineId: link.machineId, inStep: { outcome, count: results.length, ...(only ? { only } : {}) },
    text: outcome === 'sent' ? `Brought ${what} up to date on ${name}.` : `Did not replace ${what} on ${name}: it is different there.`,
  });
}
