import { getCurrentWorkspace } from '@/utils/workspace';
import type { BackgroundActor, WorkspaceAction } from '@/shared/types/accounts';
import { REVEAL_SECRETS_ACTION, decideWorkspaceAccess, workspaceActions, type AccessDecision } from './access';
import { currentAccountPrincipal, currentActor, currentStarter } from './context';
import { mayStartHostProgram } from './hostAccess';
import { denialResponse } from './requestAccess';
import { loadAccountsForWork, loadEnabledAccounts } from './store';

async function decideHere(action: WorkspaceAction, now: number): Promise<AccessDecision> {
  const principal = currentAccountPrincipal();
  const accounts = principal ? await loadEnabledAccounts() : null;
  return decideWorkspaceAccess(accounts, principal, getCurrentWorkspace(), action, now);
}

/**
 * Workspace `admin` steps that a route only recognises from its body or query
 * (`WORKSPACE_ADMIN_STEPS` in `routeCapabilities.ts`): showing stored secrets
 * in plain text, setting or changing the workspace password, and settings that
 * change what people and programs may reach. Team members
 * use a team's keys in runs but never see them (#575); only the personal or
 * team owner and admins may take these steps.
 *
 * Returns the answer to send instead, or `null` to go on. With multi-user mode
 * off there is no signed-in person in the request and this returns `null`
 * before reading anything.
 */
export async function workspaceAdminStepRefused(now = Date.now()): Promise<Response | null> {
  const decision = await decideHere(REVEAL_SECRETS_ACTION, now);
  return decision.allowed ? null : denialResponse(decision.denial, getCurrentWorkspace());
}

/** Whether the person who asks may change things here, for a step of a route that also serves those who only look. */
export const mayEditHere = async (): Promise<boolean> => (await decideHere('edit', Date.now())).allowed;

/** The answer to a person who may not use the computer FLUJO runs on, for a step of a workspace route that does; `null` to go on. */
export async function hostStepRefused(): Promise<Response | null> {
  return await mayStartHostProgram() ? null : denialResponse('host-access-required', getCurrentWorkspace());
}

/**
 * Whether the person at work may see the stored keys of this workspace. Work that goes on by itself may not, except for
 * what a person asked for who might.
 */
export async function maySeeStoredKeys(now = Date.now()): Promise<boolean> {
  const state = await loadAccountsForWork();
  if (state.mode !== 'on') return state.mode === 'off';
  const actor = currentActor();
  if (actor?.kind !== 'background') return actor !== undefined && await workspaceAdminStepRefused(now) === null;
  const person = state.accounts.users.find(({ id }) => id === actor.startedBy);
  return actor.maySeeKeys === true && person !== undefined && !person.disabled
    && workspaceActions(state.accounts, person, getCurrentWorkspace()).includes(REVEAL_SECRETS_ACTION);
}

/** What long work remembers of the person who asks for it now, for {@link runWhatWasAsked}. */
export async function whoAsks(): Promise<Pick<BackgroundActor, 'startedBy' | 'maySeeKeys'>> {
  const startedBy = currentStarter();
  return { startedBy, maySeeKeys: startedBy !== undefined && await maySeeStoredKeys() ? true : undefined };
}
