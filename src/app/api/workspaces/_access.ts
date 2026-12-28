import { NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { InvalidWorkspaceNameError, WorkspaceMutationError } from '@/utils/workspace';
import {
  getWorkspaceLayoutStatus,
  hasWorkspaceLayoutFailedRepeatedly,
  isWorkspaceLayoutRetrying,
  waitForWorkspaceLayoutReady,
  waitForWorkspaceLayoutRetry,
  workspaceLayoutFailure,
  type WorkspaceLayoutStatus,
} from '@/backend/services/workspace/layoutReadiness';
import { folderProblem } from '@/backend/services/workspace/folderProblem';
import { startupWaitFor } from '@/backend/services/workspace/startupWait';
import {
  accountRequestUser, accountsDamagedResponse, denialResponse, unknownWorkspaceResponse, type AccountRequestUser,
} from '@/backend/services/accounts/requestAccess';
import { hasHostAccess, workspaceActions } from '@/backend/services/accounts/access';
import { refusalOf } from '@/shared/refusal';
import { AccountsDamagedError } from '@/backend/services/accounts/store';

const log = createLogger('app/api/workspaces');

/**
 * "Being migrated" resets the page's patience, so it stops once two attempts
 * in a row have failed. From then until one succeeds, anything but ready is
 * "unavailable", and a preparation that never heals ends on that screen.
 */
async function layoutUnavailableResponse(request: Request, layoutStatus: WorkspaceLayoutStatus): Promise<NextResponse | null> {
  if (layoutStatus !== 'ready') {
    const preparing = layoutStatus === 'preparing' && !hasWorkspaceLayoutFailedRepeatedly();
    return NextResponse.json(
      {
        error: preparing
          ? 'Workspace data is being verified and migrated.'
          : 'Workspace storage is temporarily unavailable.',
        code: preparing ? 'WORKSPACE_LAYOUT_PREPARING' : 'WORKSPACE_LAYOUT_UNAVAILABLE',
        ...(!preparing && await mayKnowFolders(request) ? { problem: folderProblem(workspaceLayoutFailure()) } : {}),
      },
      { status: 503, headers: { 'Retry-After': preparing ? '2' : '5' } },
    );
  }
  return null;
}

/** Where the data lies on this computer is not for somebody who has not signed in. */
const mayKnowFolders = (request: Request) => signedInPerson(request).then(person => !(person instanceof Response), () => false);

/** Every request waits until the folders are ready; the answer to send when they are not. */
export async function waitForLayout(request: Request): Promise<NextResponse | null> {
  let layoutStatus = getWorkspaceLayoutStatus();
  if (layoutStatus === 'failed' || (layoutStatus === 'preparing' && isWorkspaceLayoutRetrying())) {
    // A failed preparation is tried again (#1452): wait for that attempt.
    await waitForWorkspaceLayoutRetry(startupWaitFor(request));
    layoutStatus = getWorkspaceLayoutStatus();
  }
  const unavailable = await layoutUnavailableResponse(request, layoutStatus);
  if (unavailable) return unavailable;
  try {
    await waitForWorkspaceLayoutReady();
    return null;
  } catch (error) {
    log.error('Workspace layout is unavailable', error);
    return NextResponse.json(
      { error: 'Workspace storage is temporarily unavailable.' },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
}

export function mutationErrorResponse(error: unknown, action: string): NextResponse {
  if (error instanceof InvalidWorkspaceNameError) {
    return NextResponse.json(
      {
        error: 'Workspace names must be 1–64 characters and use only letters, numbers, hyphens, or underscores.',
        code: error.code,
      },
      { status: 400 },
    );
  }
  if (error instanceof WorkspaceMutationError) {
    const status = error.code === 'WORKSPACE_INVALID_ROOTS' || error.code === 'WORKSPACE_NAME_REQUIRED'
      ? 400
      : error.code === 'WORKSPACE_NOT_FOUND'
      ? 404
      : error.code === 'DEFAULT_WORKSPACE_PROTECTED'
        ? 403
        : 409;
    return NextResponse.json(refusalOf(error), { status });
  }
  log.error(`Failed to ${action} workspace`, error);
  return NextResponse.json(
    { error: `Could not ${action} the workspace.` },
    { status: 500 },
  );
}

export type SignedIn = AccountRequestUser & { user: NonNullable<AccountRequestUser['user']> };

/**
 * Multi-user mode (#574): the signed-in person, `null` while the mode is off,
 * or the answer to send instead (signed out, damaged accounts file).
 */
export async function signedInPerson(request: Request | undefined): Promise<SignedIn | null | Response> {
  try {
    const current = await accountRequestUser(request ?? new Request('http://localhost/api/workspaces'));
    if (!current) return null;
    return current.user ? current as SignedIn : denialResponse('sign-in-required', '');
  } catch (error) {
    if (error instanceof AccountsDamagedError) return accountsDamagedResponse(error.problem, request);
    throw error;
  }
}

/** In multi-user mode, renaming, deleting and changing folders need the workspace `admin` action; folders also need host access. */
export function workspaceChangeRefused(person: SignedIn | null, name: unknown, changesRoots: boolean): Response | null {
  if (!person) return null;
  const workspace = typeof name === 'string' ? name : '';
  const actions = workspaceActions(person.accounts, person.user, workspace);
  if (!actions.includes('admin')) {
    return actions.length > 0 ? denialResponse('workspace-admin-required', workspace) : unknownWorkspaceResponse(workspace);
  }
  return changesRoots && !hasHostAccess(person.user) ? denialResponse('host-access-required', workspace) : null;
}
