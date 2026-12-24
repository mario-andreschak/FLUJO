import { FLEET_KEPT_KINDS, type FleetInStepItem, type FleetInStepResult, type FleetInStepResultItem, type FleetLeftAloneReason } from '@/shared/types/fleet';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { noteDescriptionChanged } from './describeFreshness';
import { FleetError, problemFrom } from './errors';
import { actingAsPerson, linkedMachineMark, runForLinkedMachine } from './fleetCaller';
import { fingerprintOf, itemKey, readItem, sharedPart, unchangedSince, type KeptItem } from './inStepItems';
import { changeKept, findKept, fingerprintSalt, readInStep } from './inStepStore';
import type { FleetPrincipal } from './internalAuth';
import { openDelivery, receiveOne, type Delivery } from './receive';

/**
 * `POST /api/fleet/receive/in-step` (#1892): a linked machine keeps this one in step with it. Things are stored as
 * a copy stores them, in the default workspace, but only over what that machine sent before: whatever was made,
 * changed or deleted here stays until the person chooses "Replace there". What changes shows up under "Changed by
 * other machines", where it can be taken back.
 */

const isFingerprint = (value: unknown): boolean => {
  const fingerprint = value as { content?: unknown; keys?: unknown } | null;
  return typeof fingerprint?.content === 'string' && (fingerprint.keys === undefined || typeof fingerprint.keys === 'string');
};

function checkItem(item: FleetInStepItem): void {
  if (!(FLEET_KEPT_KINDS as readonly string[]).includes(item.item.kind)) {
    throw FleetError.of('INVALID_REQUEST', 'This kind of item cannot be kept in step.', { detail: item.item.kind });
  }
  if ((item.mine !== undefined && !isFingerprint(item.mine)) || (item.theirs !== undefined && !isFingerprint(item.theirs))) {
    throw FleetError.of('INVALID_REQUEST', 'The items to keep in step did not arrive complete.');
  }
}

/**
 * What arrived, as a replacement of the item here: what the sender took out is taken out here too, and an app stays
 * switched on or off as it is here.
 */
async function replacing(current: KeptItem, data: unknown): Promise<unknown> {
  if (current.kind === 'flow' || current.kind === 'setting') return data;
  const shared = await sharedPart(current, false) as Record<string, unknown>;
  const next = { ...Object.fromEntries(Object.keys(shared).map(key => [key, undefined])), ...(data as Record<string, unknown>) };
  if (current.kind === 'model') return next;
  return { ...next, disabled: current.data.disabled, ...(shared.headers && !next.headers ? { headers: {} } : {}) };
}

/** This machine keeps the sender in step too: what just came from there must not go back. */
async function noteAgreement(peerId: string, item: KeptItem, sent: FleetInStepItem, salt: string): Promise<void> {
  const kept = findKept(await readInStep(), DEFAULT_WORKSPACE, peerId);
  if (!kept || !sent.mine) return;
  const here = await fingerprintOf(item, kept.withKeys, salt);
  await changeKept(DEFAULT_WORKSPACE, peerId, current => { current.items[itemKey(item.item)] = { here, there: sent.mine }; });
}

async function receiveKept(delivery: Delivery, sent: FleetInStepItem, salt: string): Promise<FleetInStepResultItem> {
  const base = { item: sent.item, name: sent.name, ...(sent.neededBy ? { neededBy: sent.neededBy } : {}) };
  try {
    checkItem(sent);
    const { withSecrets } = delivery.request;
    const current = await readItem(sent.item);
    if (current && sent.onlyIfMissing) return { ...base, ok: true };
    const before = current && await fingerprintOf(current, withSecrets, salt);
    const arriving = await fingerprintOf({ kind: sent.item.kind, data: sent.data } as KeptItem, sent.carriesSecrets, salt);
    if (current && before && unchangedSince(arriving, before)) {
      await noteAgreement(delivery.principal.peerId, current, sent, salt);
      return { ...base, ok: true, now: before };
    }
    if (!sent.replace) {
      const leave = (leftAlone: FleetLeftAloneReason) => ({ ...base, ok: true, leftAlone });
      if (!before && sent.theirs) return leave('deleted');
      if (before && sent.theirs && !unchangedSince(before, sent.theirs)) return leave('changed');
      if (before && !sent.theirs && before.content !== arriving.content) return leave('different');
    }
    const result = await receiveOne(delivery, current ? { ...sent, data: await replacing(current, sent.data) } : sent);
    const after = result.ok || !current ? await readItem(sent.item) : null;
    if (!after) return result;
    await noteAgreement(delivery.principal.peerId, after, sent, salt);
    return { ...result, stored: true, now: await fingerprintOf(after, withSecrets, salt) };
  } catch (error) {
    return { ...base, ok: false, problem: problemFrom(error) };
  }
}

export async function receiveInStep(principal: FleetPrincipal | null, body: unknown): Promise<FleetInStepResult> {
  const delivery = await openDelivery(principal, body);
  const salt = await fingerprintSalt();
  const sender = linkedMachineMark() ?? actingAsPerson(delivery.principal.peerId);
  const results = await runForLinkedMachine(sender, () => runWithWorkspace(DEFAULT_WORKSPACE, async () => {
    const out: FleetInStepResultItem[] = [];
    for (const item of delivery.request.items as FleetInStepItem[]) out.push(await receiveKept(delivery, item, salt));
    return out;
  }));
  if (results.some(result => result.stored)) noteDescriptionChanged();
  return { results };
}
