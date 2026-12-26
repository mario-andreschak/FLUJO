import { OWNER_ACCOUNT_MISSING } from '@/backend/services/originalOwner/types';
import type { PersonaHistoryDetails } from '@/shared/types/enduringAgent';
import { messageText } from '@/utils/shared/edgeConditions';
import { getActivityIndex } from './indexing';
import { listPersonaFlowDispatches, type PersonaFlowDispatchRecord } from './personaDispatcher';
import { DISPATCH_OUTPUT_MAX_CHARS } from './personaFlowDispatchSchema';
import { personaHistoryKey } from './personaPresentation';
import { getPersonaActivity } from './store';
import { readWholeRecords, type WholeRecordCollection } from './wholeRecords';

async function whole<T extends { id: string; personaId: string; compactedAt?: number }>(
  collection: WholeRecordCollection,
  personaId: string,
  records: readonly T[],
): Promise<{ records: T[]; removed: boolean }> {
  const short = records.flatMap(({ id, compactedAt }) => compactedAt === undefined ? [] : { id, at: compactedAt });
  const found = await readWholeRecords<T>(personaId, collection, short);
  return { records: records.map((record) => found.get(record.id) ?? record), removed: found.size < short.length };
}

function whatWasAsked(input: PersonaFlowDispatchRecord['flowInput']): string | undefined {
  const last = input?.messages?.findLast((message) => (message as { role?: unknown } | null)?.role === 'user');
  return (last && messageText((last as { content?: unknown }).content)) || input?.prompt;
}

/** Everything one entry of the history can tell, from the daily records or from what was put away. */
export async function readPersonaHistoryDetails(personaId: string, key: string): Promise<PersonaHistoryDetails | null> {
  const entry = (await getActivityIndex(personaId)).entries.find((activity) => personaHistoryKey(activity) === key);
  const known = entry && await getPersonaActivity(personaId, entry.id);
  if (!known) return null;
  const [activities, dispatches] = await Promise.all([
    whole('activities', personaId, [known]),
    whole('flow-dispatches', personaId, (await listPersonaFlowDispatches(
      personaId, ({ activityId }) => activityId === known.id, { forPage: true },
    )).filter(({ activityId, outcome }) => (activityId ?? outcome?.activityId) === known.id)),
  ]);
  const [activity] = activities.records;
  const { outcome, error, instructionContext } = dispatches.records.find(({ routingDecision }) => (
    routingDecision !== 'steered' && routingDecision !== 'coalesced')) ?? {};
  const asked = known.kind === 'maintenance' ? undefined
    : dispatches.records.flatMap(({ flowInput }) => whatWasAsked(flowInput) ?? []).join('\n\n');
  const result = known.kind === 'maintenance' ? undefined : outcome?.outputText;
  const instructions = (instructionContext ?? activity.instructionContext)?.instruction;
  const problem = error?.message ?? activity.error;
  return {
    ...(asked ? { asked } : {}),
    ...(result ? { result } : {}),
    ...(result && result.length >= DISPATCH_OUTPUT_MAX_CHARS ? { resultGoesOnInChat: true as const } : {}),
    ...(problem ? { problem } : {}),
    ...(error?.code === OWNER_ACCOUNT_MISSING ? { problemKind: 'owner_account_missing' as const } : {}),
    ...(instructions ? { instructions } : {}),
    ...(activities.removed || dispatches.removed ? { removed: true as const } : {}),
  };
}
