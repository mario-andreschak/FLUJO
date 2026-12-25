import { getCurrentWorkspace } from '@/utils/workspace';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import type { AccountsFile } from '@/shared/types/accounts';
import { activeUser, decideBackgroundAccess, decideComputerSignInUse, hasHostAccess } from './access';
import { currentAccountPrincipal, currentAutomationStarter } from './context';
import { loadAccountsForWork } from './store';

/**
 * Starting a program on the server machine (#574, step 574-4). Anyone who can
 * do that can read every person's files, so in multi-user mode it needs host
 * access: admins, or people an admin trusted with it. It is checked where the
 * program starts, not only by route, because ordinary workspace routes and
 * background work lead there too.
 *
 * Inside a signed-in request the person behind the request decides. In a
 * schedule or trigger the person who set it up decides. Without either
 * (personas, starting servers when FLUJO starts) the owner of the selected
 * workspace decides. While multi-user mode is off this allows everything,
 * exactly as before.
 */

export type HostActivity =
  | 'local-mcp-server'
  | 'local-mcp-server-launch'
  | 'command-line-model'
  | 'github-install'
  | 'system-screenshot'
  | 'owner-native-tool';

const ACTIVITY_WORDS: Readonly<Record<HostActivity, string>> = {
  'local-mcp-server': 'This connected app runs as a program on the server computer',
  'local-mcp-server-launch': 'This connected app runs as a program on the server computer',
  'command-line-model': 'This AI runs as a command-line program on the server computer',
  'github-install': 'Installing from GitHub builds and runs programs on the server computer',
  'system-screenshot': 'Taking a screenshot of the server computer',
  'owner-native-tool': 'This tool runs commands and reads folders on the server computer',
};

export class HostAccessRequiredError extends Error {
  readonly status = 403;
  readonly code = 'HOST_ACCESS_REQUIRED';
  readonly activity: HostActivity;
  constructor(activity: HostActivity) {
    super(`${ACTIVITY_WORDS[activity]}. With several people on this FLUJO, only admins and people an admin trusted with host access may ${
      activity === 'local-mcp-server-launch' ? 'add it or change what it starts' : 'start it'}. `
      + (activity === 'local-mcp-server' || activity === 'local-mcp-server-launch'
        ? 'Use the isolated container profile or a remote server instead, or ask an admin.'
        : 'Ask an admin.'));
    this.name = 'HostAccessRequiredError';
    this.activity = activity;
  }
}

function workspaceOwnerHasHostAccess(accounts: AccountsFile, workspace: string): boolean {
  const owner = Object.prototype.hasOwnProperty.call(accounts.workspaces, workspace) ? accounts.workspaces[workspace] : undefined;
  if (!owner) return false;
  if (owner.ownerType === 'user') {
    const user = accounts.users.find(candidate => candidate.id === owner.ownerId);
    return user !== undefined && hasHostAccess(user);
  }
  const team = accounts.teams.find(candidate => candidate.id === owner.ownerId);
  return team?.members.some(member => member.state === 'member' && member.role === 'owner'
    && accounts.users.some(user => user.id === member.userId && hasHostAccess(user))) === true;
}

function starterHasHostAccess(accounts: AccountsFile, workspace: string, startedBy: string, now: number): boolean {
  const starter = accounts.users.find(user => user.id === startedBy);
  return starter !== undefined && hasHostAccess(starter)
    && decideBackgroundAccess(accounts, workspace, { kind: 'background', startedBy }, now).allowed;
}

/** Whether the current person may start a program on the server now; see the top of this file for who that is in background work. */
export async function mayStartHostProgram(now = Date.now()): Promise<boolean> {
  if (isWorkerMode()) return true;
  const state = await loadAccountsForWork();
  if (state.mode === 'off') return true;
  if (state.mode === 'damaged') return false;
  const principal = currentAccountPrincipal();
  if (principal) {
    const user = activeUser(state.accounts, principal, now);
    return user !== null && hasHostAccess(user);
  }
  const startedBy = currentAutomationStarter();
  return startedBy
    ? starterHasHostAccess(state.accounts, getCurrentWorkspace(), startedBy, now)
    : workspaceOwnerHasHostAccess(state.accounts, getCurrentWorkspace());
}

/** Throw {@link HostAccessRequiredError} unless {@link mayStartHostProgram}. Call right before the program starts. */
export async function assertHostAccess(activity: HostActivity): Promise<void> {
  if (!(await mayStartHostProgram())) throw new HostAccessRequiredError(activity);
}

/**
 * Whether the current person (or, for background work, the workspace owner
 * and whoever set the automation up) may use the computer's own AI sign-in, which belongs to one person only.
 * Always true while multi-user mode is off and on a worker, which serves the
 * one owner of its workspace. See `decideComputerSignInUse`.
 */
export async function mayUseComputerSignIn(now = Date.now()): Promise<boolean> {
  if (isWorkerMode()) return true;
  const state = await loadAccountsForWork();
  if (state.mode === 'off') return true;
  if (state.mode === 'damaged') return false;
  return decideComputerSignInUse(state.accounts, currentAccountPrincipal(), getCurrentWorkspace(), now,
    currentAutomationStarter());
}
