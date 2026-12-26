import { getSchedulerService } from '@/backend/services/scheduler';
import type { AccountPrincipal } from '@/shared/types/accounts';
import { listWorkspaces, runWithWorkspace } from '@/utils/workspace';
import { peopleOfAutomations } from './automationStarter';
import { runWithAccountPrincipal } from './context';

/** The automations a person set up that wait because this person may not run things there any more. */
async function eachWaiting<T>(asker: AccountPrincipal, userId: string, answer: (id: string, canTakeOver: boolean) => T | Promise<T>): Promise<T[]> {
  const found = await Promise.all((await listWorkspaces()).map(({ name }) => runWithWorkspace(name, () => runWithAccountPrincipal(asker, async () => {
    const peopleOf = await peopleOfAutomations();
    const answers: T[] = [];
    for (const { execution } of await getSchedulerService().list()) {
      const mayNotRun = execution.enabled && execution.startedBy === userId ? peopleOf(userId).mayNotRun : undefined;
      if (mayNotRun) answers.push(await answer(execution.id, mayNotRun.canTakeOver === true));
    }
    return answers;
  }))));
  return found.flat();
}

export interface WaitingAutomations {
  waiting: number;
  /** Those the person who asks may take over. */
  canTakeOver: number;
}

export async function waitingAutomationsOf(asker: AccountPrincipal, userId: string): Promise<WaitingAutomations> {
  const all = await eachWaiting(asker, userId, (_id, canTakeOver) => canTakeOver);
  return { waiting: all.length, canTakeOver: all.filter(Boolean).length };
}

/** Whoever changes an automation is the one it runs for, so a change that changes nothing else takes it over. */
export async function takeOverAutomationsOf(asker: AccountPrincipal, userId: string): Promise<number> {
  const taken = await eachWaiting(asker, userId, async (id, canTakeOver) =>
    canTakeOver && Boolean((await getSchedulerService().update(id, { enabled: true })).execution));
  return taken.filter(Boolean).length;
}
