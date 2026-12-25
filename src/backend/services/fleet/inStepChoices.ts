import { randomUUID } from 'node:crypto';
import {
  FLEET_KEPT_KINDS, type FleetCopyItem, type FleetKeepInStepChange, type FleetKeepInStepView,
} from '@/shared/types/fleet';
import { getCurrentWorkspace } from '@/utils/workspace';
import { linkForCopy } from './copy';
import { FleetError } from './errors';
import { isKeptKind, itemKey } from './inStepItems';
import { compare, isWaiting } from './inStepPass';
import { changeInStep, findKept, readInStep } from './inStepStore';
import { AFTER_SAVE_MS, passIn, runnerOf } from './keepInStep';
import { getLink } from './links';
import { isAway } from './reachReports';

/** "Keep up to date there" on the Machines page (#1892): what is chosen, what it came to, and changing it. */

/** What of the current workspace is kept in step with `machineId`. */
export async function keepInStepView(machineId: string): Promise<FleetKeepInStepView> {
  const workspace = getCurrentWorkspace();
  const link = await getLink(machineId);
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine is not connected.', { action: 'Connect it on the page Machines first.' });
  const file = await readInStep();
  const kept = findKept(file, workspace, machineId);
  if (!kept || kept.kinds.length === 0) return { kinds: [], withKeys: false, working: false, waiting: 0, away: false, leftAlone: [], failed: [] };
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
  const validItem = (item: FleetCopyItem | null) => typeof item?.id === 'string' && isKeptKind(item.kind);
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
    if (kept.kinds.every(kind => kind === 'setting')) kept.withKeys = false;
    for (const item of change.replace ?? []) {
      const record = kept.items[itemKey(item)];
      if (record?.open?.leftAlone) record.replace = randomUUID();
    }
    delete kept.problem;
  });
  passIn(workspace, machineId, 0);
  return keepInStepView(machineId);
}
