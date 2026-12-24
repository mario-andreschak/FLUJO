import { getCurrentWorkspace } from '@/utils/workspace';
import { currentAccountPrincipal, currentAutomationStarter } from './context';
import { decideWorkspaceAccess } from './access';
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
 * Whether this person should be asked to take over automations without a
 * recorded person: in a team workspace they were set up before FLUJO remembered who did
 * it, so they still act for the team's owners. Somebody who may only look is
 * not asked.
 */
export async function unattributedAutomationsNeedSomeone(now = Date.now()): Promise<boolean> {
  const accounts = await loadEnabledAccounts();
  const workspace = getCurrentWorkspace();
  return accounts !== null && Object.prototype.hasOwnProperty.call(accounts.workspaces, workspace)
    && accounts.workspaces[workspace].ownerType === 'team'
    && decideWorkspaceAccess(accounts, currentAccountPrincipal(), workspace, 'edit', now).allowed;
}
