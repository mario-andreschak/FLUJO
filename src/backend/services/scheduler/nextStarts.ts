import { openListedAutomations, savedAutomations } from './listedAutomations';
import { getSchedulerService } from '.';

export interface NextStart { id: string; title: string; at: number }

/** The automation of each Persona that starts next, as the page Automations says it. */
export async function nextStartsOfPersonas(): Promise<ReadonlyMap<string, NextStart>> {
  await openListedAutomations();
  const scheduler = getSchedulerService();
  const starts = new Map<string, NextStart>();
  for (const execution of savedAutomations()) {
    const { id, name, personaId } = execution;
    const at = personaId ? Date.parse(scheduler.getStatus(execution).nextRun ?? '') : NaN;
    if (!personaId || Number.isNaN(at) || at >= (starts.get(personaId)?.at ?? Infinity)) continue;
    starts.set(personaId, { id, title: name, at });
  }
  return starts;
}
