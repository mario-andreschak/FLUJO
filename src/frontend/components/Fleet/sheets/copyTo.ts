import type { Translator } from '@/frontend/i18n/core';
import type { FleetCopyItem, FleetCopyRequest, FleetCopyResult, FleetCopyResultItem, FleetMachineCopied, FleetProblem } from '@/shared/types/fleet';
import { FLEET_API, fleetLines, fleetRequest, made } from '../api';
import { sameItem } from './localItems';

const COPY_TIMEOUT_MS = 5 * 60_000;

/** What came of the copy on one machine. A `problem` beside a `result` came later. */
export interface CopyAnswer {
  isWaiting?: true;
  result?: FleetCopyResult;
  problem?: FleetProblem;
}

/** Sends to all machines at the same time; `onAnswer` hears of each one as soon as it is done. */
export async function copyTo(machineIds: readonly string[], request: FleetCopyRequest, onAnswer: (machineId: string, answer: CopyAnswer) => void, t: Translator): Promise<void> {
  if (machineIds.length === 1) {
    const [machineId] = machineIds;
    const answer = await fleetRequest<FleetCopyResult>(FLEET_API.machineCopy(machineId), { method: 'POST', body: request, timeoutMs: COPY_TIMEOUT_MS }, t);
    onAnswer(machineId, answer.ok ? { result: answer.data } : { problem: answer.problem });
    return;
  }
  const waiting = new Set(machineIds);
  const problem = await fleetLines<Partial<FleetMachineCopied>>(FLEET_API.machinesCopy, { method: 'POST', body: { machineIds, ...request } }, ({ machineId, ...answer }) => {
    if (machineId && waiting.delete(machineId)) onAnswer(machineId, answer);
  }, t);
  const missing = problem ?? made('INTERNAL', t('fleet.problem.unreadable'), { action: t('fleet.problem.tryAgainAction') });
  waiting.forEach((machineId) => onAnswer(machineId, { problem: missing }));
}

/** The results of a machine after some of its things were sent once more. */
export function withNewer(before: FleetCopyResult, { results: newer }: FleetCopyResult): FleetCopyResult {
  const newerOf = (item: FleetCopyItem): FleetCopyResultItem | undefined => newer.find((entry) => sameItem(entry.item, item));
  const results = before.results.map((entry) => newerOf(entry.item) ?? entry);
  return { ...before, results, problem: results.every(({ ok }) => ok) ? undefined : before.problem };
}
