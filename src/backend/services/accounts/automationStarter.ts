import { getCurrentWorkspace } from '@/utils/workspace';
import type { PeopleOfAutomation } from '@/shared/types/plannedExecution';
import { currentAccountPrincipal, currentAutomationStarter } from './context';
import { decideBackgroundAccess, decideWorkspaceAccess } from './access';
import { loadEnabledAccounts } from './store';

/**
 * Who set up an automation (#575). The scheduler records this on every create
 * and every change except a move to another folder. A schedule or trigger body
 * never decides it: any `startedBy` it carries is dropped, and in multi-user
 * mode the signed-in person behind the request is recorded instead, or, when an
 * automation makes or changes one, the person that automation runs for. With
 * the mode off there is no such person, so nothing is added and the stored
 * data stays exactly as before.
 *
 * Automatic runs act for `startedBy` (`runForAutomationStarter`): they start
 * programs on the server only when that person may, and pause while that person
 * may not run things in the workspace (removed from the team, made a viewer,
 * turned off). They resume by themselves when the person may again, or once
 * someone who may changes the automation.
 */
export function withAutomationStarter<T>(body: T): T {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const { startedBy: _ignored, ...rest } = body as Record<string, unknown>;
  const startedBy = currentAccountPrincipal()?.userId ?? currentAutomationStarter();
  return (startedBy ? { ...rest, startedBy } : rest) as T;
}

/**
 * For whom an automation of this workspace runs, and why it may not run now, by
 * the person recorded for it. One without a recorded person runs for the owner,
 * in a team for all of its owners, until somebody takes it over. Somebody who
 * may only look is not asked to. A FLUJO with one person has nothing to say.
 */
export async function peopleOfAutomations(now = Date.now()): Promise<(startedBy?: string) => PeopleOfAutomation> {
  const accounts = await loadEnabledAccounts();
  if (!accounts) return () => ({});
  const workspace = getCurrentWorkspace();
  const owner = Object.prototype.hasOwnProperty.call(accounts.workspaces, workspace) ? accounts.workspaces[workspace] : undefined;
  const ownerId = owner?.ownerType === 'user' ? owner.ownerId : undefined;
  const nameOf = (id?: string) => accounts.users.find(user => user.id === id)?.displayName;
  const mayTakeOver = decideWorkspaceAccess(accounts, currentAccountPrincipal(), workspace, 'edit', now).allowed;
  return startedBy => {
    const decision = decideBackgroundAccess(accounts, workspace, { kind: 'background', ...(startedBy ? { startedBy } : {}) }, now);
    const runsFor = accounts.users.length > 1 ? nameOf(startedBy ?? ownerId) : undefined;
    const isStarterOut = !decision.allowed && decision.denial === 'starter-lost-access';
    const nameOfMissing = nameOf(isStarterOut ? startedBy : ownerId);
    return {
      ...(runsFor ? { runsFor } : {}),
      ...(!startedBy && owner?.ownerType === 'team' && mayTakeOver ? { needsStarter: true as const } : {}),
      ...(decision.allowed ? {} : {
        mayNotRun: {
          who: isStarterOut ? 'starter' as const : 'owner' as const,
          ...(nameOfMissing ? { name: nameOfMissing } : {}),
          ...(isStarterOut && mayTakeOver ? { canTakeOver: true as const } : {}),
        },
      }),
    };
  };
}
