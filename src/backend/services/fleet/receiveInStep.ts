import type { FleetInStepItem, FleetInStepResult, FleetInStepResultItem, FleetItemFingerprint, FleetKeptKind, FleetLeftAloneReason } from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import { createLogger } from '@/utils/logger';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { noteDescriptionChanged } from './describeFreshness';
import { FleetError, problemFrom } from './errors';
import { actingAsPerson, linkedMachineMark, runForLinkedMachine } from './fleetCaller';
import { fingerprintOf, isKeptKind, losesKeys, readItem, sharedPart, unchangedSince, withFormerAppNames, withKeysOf, withoutTypedHeaders, type KeptItem } from './inStepItems';
import { changeInStep, findKept, fingerprintSalt, itemKey, readInStep, receivedFrom, type Receipt } from './inStepStore';
import type { FleetPrincipal } from './internalAuth';
import { openDelivery, receiveOne, type Delivery } from './receive';
import { inFleetQueue } from './store';

/**
 * `POST /api/fleet/receive/in-step` (#1892): a linked machine keeps this one in step with it. Things are stored as
 * a copy stores them, in the default workspace, but only over what that machine sent before: whatever was made,
 * changed or deleted here stays until the person chooses "Replace there". What changes shows up under "Changed by
 * other machines", where it can be taken back.
 *
 * What arrives is written down here before and after it is stored, so an answer that gets lost, or a stop in the
 * middle, never makes it look like something the person changed.
 */

const log = createLogger('backend/services/fleet/receiveInStep');

const isFingerprint = (value: unknown): boolean => {
  const fingerprint = value as { content?: unknown; keys?: unknown } | null;
  return typeof fingerprint?.content === 'string' && (fingerprint.keys === undefined || typeof fingerprint.keys === 'string');
};

function checkedKind(item: FleetInStepItem): FleetKeptKind {
  const { kind } = item.item;
  if (!isKeptKind(kind)) throw FleetError.of('INVALID_REQUEST', 'This kind of item cannot be kept in step.', { detail: kind });
  if ((item.mine !== undefined && !isFingerprint(item.mine)) || (item.theirs !== undefined && !isFingerprint(item.theirs))
      || (item.formerly !== undefined && typeof item.formerly !== 'string')) {
    throw FleetError.of('INVALID_REQUEST', 'The items to keep in step did not arrive complete.');
  }
  return kind;
}

function senderWorkspace(body: unknown): string {
  const workspace = (body as { workspace?: unknown } | null)?.workspace;
  if (typeof workspace !== 'string') throw FleetError.of('INVALID_REQUEST', 'The items to keep in step did not arrive complete.');
  return workspace;
}

/**
 * What arrived, as a replacement of the item here: what the sender took out is taken out here too, and an app stays
 * switched on or off as it is here.
 */
async function replacing(current: KeptItem, sent: FleetInStepItem): Promise<unknown> {
  if (current.kind === 'flow' || current.kind === 'setting') return sent.data;
  const shared = await sharedPart(current, sent.carriesSecrets) as Record<string, unknown>;
  const next = { ...Object.fromEntries(Object.keys(shared).map(key => [key, undefined])), ...(sent.data as Record<string, unknown>) };
  if (current.kind === 'model') return next;
  return { ...next, disabled: current.data.disabled, ...(shared.headers && !next.headers ? { headers: {} } : {}) };
}

interface Arrival {
  sent: FleetInStepItem;
  salt: string;
  /** The item as it was sent. */
  arriving: FleetItemFingerprint;
  receipt?: Receipt;
}

/** What the item here looks like when nobody touched it. A sender that never heard what it brought last has nothing to say about it. */
function knownStates({ sent, receipt }: Arrival): FleetItemFingerprint[] {
  const heardNothing = Boolean(receipt?.left && receipt.heard && sent.theirs
    && receipt.heard.content === sent.theirs.content && receipt.heard.keys === sent.theirs.keys);
  return [receipt?.left, receipt?.arriving, heardNothing ? undefined : sent.theirs].filter(state => state !== undefined);
}

/** The item here, also as it was before its apps got other names, or before the person typed in the headers that a copy without keys leaves out. */
async function statesHere({ sent, salt }: Arrival, current: KeptItem, before: FleetItemFingerprint): Promise<FleetItemFingerprint[]> {
  if (current.kind === 'flow') return [before, await fingerprintOf({ kind: current.kind, data: await withFormerAppNames(current.data, sent.data as Flow) }, false, salt)];
  if (current.kind !== 'mcp-server' || sent.carriesSecrets) return [before];
  return [before, await fingerprintOf({ kind: current.kind, data: await withoutTypedHeaders(current.data) }, false, salt)];
}

/** The same choice "Replace there" as the last time: that was done, and what is here now came after it. */
const isRepeatedChoice = ({ sent, receipt }: Arrival) => typeof sent.replace === 'string' && sent.replace === receipt?.replaced;

async function wouldLoseKeys({ sent }: Arrival, current: KeptItem, agreed: readonly FleetItemFingerprint[]): Promise<boolean> {
  if (sent.carriesSecrets) return !agreed.some(state => state.keys) && losesKeys(current, { kind: current.kind, data: sent.data });
  return (current.kind === 'model' || current.kind === 'mcp-server') && (await withKeysOf(current, await replacing(current, sent))).losesKeys;
}

/** Why the item here stays as it is, or nothing when it is still as the sender left it. */
async function reasonToLeave(arrival: Arrival, current: KeptItem | null, before: FleetItemFingerprint | null): Promise<FleetLeftAloneReason | undefined> {
  const { sent, arriving, receipt } = arrival;
  if (sent.replace && !isRepeatedChoice(arrival)) return undefined;
  if (!current || !before) return sent.theirs || receipt?.left ? 'deleted' : undefined;
  const known = knownStates(arrival);
  const changed = known.length > 0 ? 'changed' : 'different';
  const here = await statesHere(arrival, current, before);
  const agreed = known.filter(state => here.some(now => unchangedSince(now, state)));
  if (agreed.length === 0 && (known.length > 0 || before.content !== arriving.content)) return changed;
  return await wouldLoseKeys(arrival, current, agreed) ? changed : undefined;
}

interface Settled {
  result: FleetInStepResultItem;
  /** The item here, when it holds what was sent. */
  item?: KeptItem;
}

async function receiveKept(delivery: Delivery, arrival: Arrival): Promise<Settled> {
  const { sent, salt, arriving } = arrival;
  const base = { item: sent.item, name: sent.name, ...(sent.neededBy ? { neededBy: sent.neededBy } : {}) };
  const sameName = await readItem(sent.item);
  if (sameName && sent.onlyIfMissing) return { result: { ...base, ok: true } };
  const renamed = !sameName && sent.formerly ? await readItem({ kind: sent.item.kind, id: sent.formerly }) : null;
  const current = sameName ?? renamed;
  const before = current && await fingerprintOf(current, sent.carriesSecrets, salt);
  if (current && before && unchangedSince(arriving, before)) {
    return { result: { ...base, ok: true, now: before }, item: current };
  }
  const leftAlone = await reasonToLeave(arrival, current, before);
  const comesBeside = leftAlone !== undefined && leftAlone !== 'deleted' && sent.onlyIfMissing;
  if (leftAlone && !comesBeside) return { result: { ...base, ok: true, leftAlone } };
  const replaced = comesBeside ? null : current;
  const result = await receiveOne(delivery, {
    ...sent, data: replaced ? await replacing(replaced, sent) : sent.data, formerly: replaced && replaced === renamed ? sent.formerly : undefined,
  });
  const after = result.ok || !replaced ? await readItem(sent.item) : null;
  if (!after) return { result };
  return { result: { ...result, stored: true, now: await fingerprintOf(after, sent.carriesSecrets, salt) }, item: after };
}

/** Writes down what is here now, also for the way back: what just came from there must not go back. */
async function noteSettled(peerId: string, workspace: string, arrivals: readonly Arrival[], settled: readonly Settled[], salt: string): Promise<void> {
  const withKeys = findKept(await readInStep(), DEFAULT_WORKSPACE, peerId)?.withKeys ?? false;
  const mine = await Promise.all(settled.map(({ item }) => item && fingerprintOf(item, withKeys, salt)));
  await changeInStep(file => {
    const receipts = receivedFrom(file, peerId, workspace);
    const kept = findKept(file, DEFAULT_WORKSPACE, peerId);
    arrivals.forEach(({ sent, receipt }, index) => {
      const key = itemKey(sent.item);
      const { now } = settled[index].result;
      if (now) receipts[key] = { left: now, ...(sent.theirs ? { heard: sent.theirs } : {}), ...(typeof sent.replace === 'string' ? { replaced: sent.replace } : {}) };
      else if (receipt) receipts[key] = receipt;
      else delete receipts[key];
      const here = mine[index];
      if (kept && here && sent.mine) kept.items[key] = { here, there: sent.mine };
    });
  });
}

const noted = (work: Promise<void>): Promise<void> => work.catch(error => log.warn('Could not write down what a linked machine brought here', error));

async function receiveAll(delivery: Delivery, workspace: string): Promise<FleetInStepResultItem[]> {
  const { peerId } = delivery.principal;
  const salt = await fingerprintSalt();
  const receipts = receivedFrom(structuredClone(await readInStep()), peerId, workspace);
  const arrivals: Arrival[] = [];
  const sentItems = delivery.request.items as FleetInStepItem[];
  const formerKey = ({ item, formerly }: FleetInStepItem) => formerly === undefined ? undefined : itemKey({ ...item, id: formerly });
  const formerKeys = new Set(sentItems.map(formerKey));
  /** What is known of a renamed app stands under its old name, which may be the name of another app by now. */
  const receiptOf = (sent: FleetInStepItem): Receipt | undefined => {
    const key = itemKey(sent.item);
    const former = formerKey(sent);
    return (formerKeys.has(key) ? undefined : receipts[key]) ?? (former ? receipts[former] : undefined);
  };
  const refused: FleetInStepResultItem[] = [];
  for (const sent of sentItems) {
    try {
      const arriving = await fingerprintOf({ kind: checkedKind(sent), data: sent.data }, sent.carriesSecrets, salt);
      arrivals.push({ sent, salt, arriving, receipt: receiptOf(sent) });
    } catch (error) {
      refused.push({ item: sent.item, name: sent.name, ok: false, problem: problemFrom(error) });
    }
  }
  await noted(changeInStep(file => {
    const saved = receivedFrom(file, peerId, workspace);
    for (const { sent, arriving } of arrivals) saved[itemKey(sent.item)] = { ...saved[itemKey(sent.item)], arriving };
  }));
  const settled: Settled[] = [];
  for (const arrival of arrivals) {
    const { item, name, neededBy } = arrival.sent;
    settled.push(await receiveKept(delivery, arrival).catch((error): Settled => ({
      result: { item, name, ...(neededBy ? { neededBy } : {}), ok: false, problem: problemFrom(error) },
    })));
  }
  await noted(noteSettled(peerId, workspace, arrivals, settled, salt));
  return [...settled.map(({ result }) => result), ...refused];
}

export async function receiveInStep(principal: FleetPrincipal | null, body: unknown): Promise<FleetInStepResult> {
  const delivery = await openDelivery(principal, body);
  const workspace = senderWorkspace(body);
  const { peerId } = delivery.principal;
  const sender = linkedMachineMark() ?? actingAsPerson(peerId);
  const results = await inFleetQueue(`in-step from ${peerId}`, () => runForLinkedMachine(sender, () =>
    runWithWorkspace(DEFAULT_WORKSPACE, () => receiveAll(delivery, workspace))));
  if (results.some(result => result.stored)) noteDescriptionChanged();
  return { results };
}
