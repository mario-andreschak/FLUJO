import { interruptedTasks } from '@/backend/services/originalOwner/interrupted';
import type { PersonaMemoryUpkeepResult, PersonaWorkItem } from '@/shared/types/enduringAgent';

import { nothingNewSummary, type MemoryMaintenanceResult } from './memoryMaintenance';
import { describeReading } from './memoryUpkeepReading';
import { listPersonaFlowDispatches, type PersonaFlowDispatchRecord } from './personaDispatcher';
import type { ActivityResults } from './personaPresentation';

const PERSONA_RESULT_SUMMARY_LIMIT = 600;

function boundedResultSummary(value: string | undefined): string | undefined {
  const compact = value?.trim().replace(/\s+/g, ' ');
  if (!compact) return undefined;
  if (compact.length <= PERSONA_RESULT_SUMMARY_LIMIT) return compact;
  return `${compact.slice(0, PERSONA_RESULT_SUMMARY_LIMIT - 3).trimEnd()}...`;
}

function maintenanceResultSummary(result: MemoryMaintenanceResult): string {
  switch (result.status) {
    case 'saved':
      return nothingNewSummary(result) ?? `Saved ${result.createdCount} of ${result.proposedCount} proposed memory candidate${result.proposedCount === 1 ? '' : 's'}.${
        result.known.length > 0 ? ` ${result.known.length} already known.` : ''
      }`;
    case 'no_proposals':
      return 'No durable memory candidates were proposed.';
    case 'invalid_output': {
      const first = result.issues[0];
      const location = first?.path ? ` at ${first.path}` : '';
      const count = result.proposedCount;
      return count > 0
        ? `Rejected ${count} proposed memory candidate${count === 1 ? '' : 's'}: maintenance output failed validation${location}.`
        : `Saved 0 memory candidates: maintenance output failed validation${location}.`;
    }
    case 'rejected':
      return `Saved 0 of ${result.proposedCount} proposed memory candidate${result.proposedCount === 1 ? '' : 's'} because the proposals did not reference supplied evidence.`;
    case 'disabled':
      return 'Memory candidate creation was disabled for this Activity.';
  }
}

/** What came of the finished work, in few words. */
export function resultsOf(dispatches: readonly PersonaFlowDispatchRecord[]): Required<ActivityResults> {
  const resultByActivityId = new Map<string, string>();
  const memoryUpkeepByActivityId = new Map<string, PersonaMemoryUpkeepResult>();
  for (const { state, admission, activityId, outcome, maintenanceResult, maintenancePlan } of dispatches) {
    const id = activityId ?? outcome?.activityId;
    if (state !== 'completed' || !id) continue;
    if (admission.kind === 'maintenance') {
      if (!maintenanceResult) continue;
      const { status, createdCount } = maintenanceResult;
      const read = maintenancePlan?.read;
      memoryUpkeepByActivityId.set(id, {
        status,
        createdCount,
        ...(read && read.done < read.of ? { read: describeReading(read) } : {}),
        ...(read?.passedOver ? { passedOver: read.passedOver } : {}),
      });
      resultByActivityId.set(id, maintenanceResultSummary(maintenanceResult));
      continue;
    }
    const result = outcome?.status === 'completed' ? boundedResultSummary(outcome.outputText) : undefined;
    if (result) resultByActivityId.set(id, result);
  }
  return { resultByActivityId, memoryUpkeepByActivityId };
}

/** The dispatches that are not over yet, and those of the named Activities. No other one is opened. */
export function dispatchesToShow(personaId: string, activityIds: ReadonlySet<string>): Promise<PersonaFlowDispatchRecord[]> {
  return listPersonaFlowDispatches(
    personaId,
    ({ state, activityId }) => state === 'open' || (activityId !== undefined && activityIds.has(activityId)),
    { forPage: true },
  );
}

/** The tasks that stopped in the middle: not over yet, and nothing works on them. */
export function interruptedAmong(
  personaId: string, workItems: readonly PersonaWorkItem[], dispatches: readonly PersonaFlowDispatchRecord[],
): Promise<Set<string>> {
  const atWork = new Set(dispatches.filter(({ state }) => !['completed', 'error', 'cancelled'].includes(state))
    .map(({ admission }) => admission.source.sourceId));
  return interruptedTasks(personaId, workItems
    .filter(({ id, status }) => !atWork.has(id) && status !== 'completed' && status !== 'cancelled').map(({ id }) => id));
}
