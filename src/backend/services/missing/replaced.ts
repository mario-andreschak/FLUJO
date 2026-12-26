import type { ChangedPlaces } from '@/shared/types/chatPage';
import type { PlannedExecution } from '@/shared/types/plannedExecution';

/** Gives something back what it worked with before. `false`: somebody changed it since, and that stays. It throws when it did not work now. */
export interface PutBack {
  name: string;
  run: () => Promise<boolean>;
}

/** What works with something else now, and why the rest could not be changed. */
export interface Replaced extends ChangedPlaces {
  putBack: PutBack[];
  error?: string;
}

/** Call it right after the change, with the automation as it was. */
export async function automationPutBack(before: PlannedExecution): Promise<PutBack['run']> {
  const scheduler = (await import('@/backend/services/scheduler')).getSchedulerService();
  const changed = await scheduler.get(before.id);
  return async () => Boolean(changed) && scheduler.putBack(before, changed!);
}
