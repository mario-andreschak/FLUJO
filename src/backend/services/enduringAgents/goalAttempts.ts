import type { PersonaActivity } from '@/shared/types/enduringAgent';
import { getPersonaWorkItem, listPersonaActivities, listPersonaWorkItems } from './store';
import { readWholeRecords } from './wholeRecords';

/** Every finished attempt at a goal or task and the tasks under it, the newest first, some at a time. */
export async function listGoalAttempts(personaId: string, taskId: string, { offset, limit }: { offset: number; limit: number }) {
  if (!await getPersonaWorkItem(personaId, taskId)) throw new Error('There is no such goal or task.');
  const tasks = new Set([taskId, ...(await listPersonaWorkItems(personaId))
    .filter(({ parentGoalId }) => parentGoalId === taskId).map(({ id }) => id)]);
  const attempts = (await listPersonaActivities(personaId))
    .filter(({ completedAt, source }) => completedAt !== undefined && source.kind === 'assignment' && tasks.has(source.sourceId!))
    .toSorted((left, right) => right.completedAt! - left.completedAt! || right.id.localeCompare(left.id));
  const shown = attempts.slice(offset, offset + limit);
  const whole = await readWholeRecords<PersonaActivity>(personaId, 'activities', shown.flatMap(({ id, error, status, compactedAt }) => (
    status === 'error' && !error && compactedAt !== undefined ? { id, at: compactedAt } : [])));
  return {
    total: attempts.length,
    items: shown.map((activity) => ({
      task_id: activity.source.sourceId,
      ended_at: new Date(activity.completedAt!).toISOString(),
      status: activity.status,
      resolution: activity.outcome?.resolution,
      summary: activity.outcome?.summary,
      next_action: activity.outcome?.nextAction,
      blocker_kind: activity.outcome?.blockerKind,
      problem: activity.error ?? whole.get(activity.id)?.error,
      conversation_id: activity.conversationId,
    })),
  };
}
