import { distinctWorkspaceNames } from '@/utils/shared/distinctNames';
import { shownTeamNames } from '@/backend/services/accounts/teams';
import { listWorkspaces } from '@/utils/workspace';
import {
  addUser, assignWorkspace, changeUser, mayAdminister, publicUser, removeUser,
} from '@/backend/services/accounts/admin';
import { accountRequestUser, type AccountRequestUser } from '@/backend/services/accounts/requestAccess';
import {
  accountErrorResponse, adminRequired, json, multiUserOff, readJsonObject, sameOriginChange, signInRequired,
} from '../_shared';
import { refusal } from '@/shared/refusal';

// FLUJO_INSTALLATION_WIDE_ROUTE: admins manage the people of a multi-user installation (#574).

export const runtime = 'nodejs';

type Admin = AccountRequestUser & { user: NonNullable<AccountRequestUser['user']> };

async function admin(request: Request): Promise<Admin | Response> {
  const current = await accountRequestUser(request);
  if (!current) return multiUserOff();
  if (!current.user) return signInRequired();
  if (!mayAdminister(current.user)) return adminRequired();
  return current as Admin;
}

/** Everyone, and who owns each workspace. Unassigned workspaces have `ownerId: null`. */
export async function GET(request: Request): Promise<Response> {
  try {
    const current = await admin(request);
    if (current instanceof Response) return current;
    const { accounts } = current;
    const listed = await listWorkspaces();
    const workspaceNames = distinctWorkspaceNames(listed);
    const teamNames = shownTeamNames(accounts);
    const workspaces = listed.map(workspace => {
      const owner = Object.prototype.hasOwnProperty.call(accounts.workspaces, workspace.name)
        ? accounts.workspaces[workspace.name] : undefined;
      return { name: workspace.name, shownName: workspaceNames.get(workspace.name), ownerType: owner?.ownerType ?? null, ownerId: owner?.ownerId ?? null };
    });
    return json({
      revision: accounts.revision,
      me: current.user.id,
      users: accounts.users.map(publicUser),
      teams: accounts.teams.map(team => ({ id: team.id, name: team.name, shownName: teamNames.get(team.id) })),
      workspaces,
    });
  } catch (error) {
    return accountErrorResponse(error);
  }
}

/** Add a person: `{ name, displayName?, password, role?, hostAccess?, teamId? }`. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  try {
    const current = await admin(request);
    if (current instanceof Response) return current;
    const body = await readJsonObject(request);
    if (!body) return json({ error: 'Send the new person as JSON.' }, 400);
    return json({ user: await addUser(body, current.user.id) }, 201);
  } catch (error) {
    return accountErrorResponse(error);
  }
}

/** Change a person: `{ id, name?, disabled?, role?, hostAccess?, displayName?, password?, expectedRevision? }`. */
export async function PATCH(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  try {
    const current = await admin(request);
    if (current instanceof Response) return current;
    const body = await readJsonObject(request);
    if (!body || typeof body.id !== 'string') return json({ error: 'Say which person to change.' }, 400);
    const expected = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined;
    return json({ user: await changeUser(body.id, body, current.user.id, expected) });
  } catch (error) {
    return accountErrorResponse(error);
  }
}

/** Take a person off the list for good: `{ id, deletesWorkspaces? }`. Their own workspaces go to whoever asks, or into the trash. */
export async function DELETE(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  try {
    const current = await admin(request);
    if (current instanceof Response) return current;
    const body = await readJsonObject(request);
    if (typeof body?.id !== 'string') return json({ error: 'Say which person to remove.' }, 400);
    await removeUser(body.id, current.user, body.deletesWorkspaces === true);
    return json({ removed: body.id });
  } catch (error) {
    return accountErrorResponse(error);
  }
}

/** Give a workspace to a person or a team: `{ workspace, ownerId, ownerType? }` (`ownerType` is `user` or `team`). */
export async function PUT(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  try {
    const current = await admin(request);
    if (current instanceof Response) return current;
    const body = await readJsonObject(request);
    if (!body || typeof body.workspace !== 'string' || typeof body.ownerId !== 'string') {
      return json({ error: 'Say which workspace goes to which person.' }, 400);
    }
    if (!(await listWorkspaces()).some(workspace => workspace.name === body.workspace)) {
      return json(refusal('WORKSPACE_NOT_FOUND', `Unknown workspace: ${body.workspace}`), 404);
    }
    const ownerType = body.ownerType === 'team' ? 'team' : 'user';
    await assignWorkspace(body.workspace, body.ownerId, current.user, Date.now(), ownerType);
    return json({ workspace: body.workspace, ownerId: body.ownerId, ownerType });
  } catch (error) {
    return accountErrorResponse(error);
  }
}
