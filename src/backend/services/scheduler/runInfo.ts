import type { PlannedExecution, TriggerFirePayload } from '@/shared/types/plannedExecution';
import { OWN_ZONE } from './ownZone';
import { loadLastRunRecord } from './runHistory';

/**
 * What an agent is told about when and why it runs. A start with a trusted delivery id may be handed over again, so it
 * is told nothing that is different the next time.
 */
export async function runInfoOf(
  { id, name, trigger }: PlannedExecution,
  { kind, cause }: TriggerFirePayload,
  { firedAt, deliveryId, nextRun }: { firedAt: string; deliveryId?: string; nextRun?: string | null },
): Promise<Record<string, unknown>> {
  const known = {
    executionName: name,
    trigger: kind,
    ...(cause?.due ? { note: `This run was due at ${cause.due} and comes late, because FLUJO was not running then. Say in one short sentence of your answer that it is late.` } : {}),
  };
  if (deliveryId) return { ...known, deliveryId };
  const lastRun = await loadLastRunRecord(id);
  return {
    ...known,
    now: firedAt,
    timezone: ('timezone' in trigger && trigger.timezone) || OWN_ZONE,
    lastRun: lastRun ? { at: lastRun.firedAt, status: lastRun.status } : null,
    nextPlannedRun: nextRun ?? null,
  };
}
