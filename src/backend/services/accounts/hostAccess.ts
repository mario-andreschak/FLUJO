import { getCurrentWorkspace } from '@/utils/workspace';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { activeUser, decideBackgroundAccess, decideComputerSignInUse, hasHostAccess, peopleBehind } from './access';
import { currentAccountPrincipal, currentAutomationStarter } from './context';
import { loadAccountsState } from './store';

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
  readonly code = HOST_ACCESS_REQUIRED;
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

/** Whether the current person may start a program on the server now; see the top of this file for who that is in background work. */
export async function mayStartHostProgram(now = Date.now()): Promise<boolean> {
  if (isWorkerMode()) return true;
  const state = await loadAccountsState();
  if (state.mode === 'off') return true;
  if (state.mode === 'damaged') return false;
  const principal = currentAccountPrincipal();
  if (principal) {
    const user = activeUser(state.accounts, principal, now);
    return user !== null && hasHostAccess(user);
  }
  const startedBy = currentAutomationStarter();
  const workspace = getCurrentWorkspace();
  if (startedBy && !decideBackgroundAccess(state.accounts, workspace, { kind: 'background', startedBy }, now).allowed) return false;
  return peopleBehind(state.accounts, workspace, { kind: 'background', startedBy }).some(hasHostAccess);
}

/** The names of those who can let others use this computer. Nobody while everybody may. */
export async function namesOfAdmins(): Promise<string[]> {
  const { mode, accounts } = await loadAccountsState();
  return mode === 'on' ? accounts.users.filter(({ role, disabled }) => role === 'admin' && !disabled).map(({ displayName }) => displayName) : [];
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
  const state = await loadAccountsState();
  if (state.mode === 'off') return true;
  if (state.mode === 'damaged') return false;
  return decideComputerSignInUse(state.accounts, currentAccountPrincipal(), getCurrentWorkspace(), now,
    currentAutomationStarter());
}
