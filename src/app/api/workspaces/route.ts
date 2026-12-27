import { NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import {
  DEFAULT_WORKSPACE,
  assertWorkspaceRoots,
  listWorkspaces,
  createNamedWorkspace,
  renameWorkspace,
  runWithWorkspace,
  updateWorkspaceRoots,
  type WorkspaceInfo,
} from '@/utils/workspace';
import { mcpService } from '@/backend/services/mcp';
import { deleteWorkspace } from '@/backend/services/workspace/workspaceDeletion';
import {
  hasHostAccess, listAccessibleWorkspaces, mayCreateWorkspaceFor, workspaceActions,
} from '@/backend/services/accounts/access';
import { recordWorkspaceCreated } from '@/backend/services/accounts/admin';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';
import type { AccountsFile, WorkspaceOwnerName, WorkspaceRight } from '@/shared/types/accounts';
import { mutationErrorResponse, signedInPerson, waitForLayout, workspaceChangeRefused, type SignedIn } from './_access';

// FLUJO_INSTALLATION_WIDE_ROUTE: discovers and manages workspace namespaces.

const log = createLogger('app/api/workspaces');

async function requestBody(request: Request): Promise<Record<string, unknown> | null> {
  const body = await readJsonBodyOr(request, null);
  return body && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
}

function ownerName({ workspaces, users, teams }: AccountsFile, me: string, workspace: string): WorkspaceOwnerName | undefined {
  const owner = Object.hasOwn(workspaces, workspace) ? workspaces[workspace] : undefined;
  const name = owner?.ownerType === 'team'
    ? teams.find(({ id }) => id === owner.ownerId)?.name
    : users.find(({ id }) => id === owner?.ownerId)?.displayName;
  if (!owner || name === undefined) return undefined;
  return { kind: owner.ownerType === 'team' ? 'team' : owner.ownerId === me ? 'me' : 'person', id: owner.ownerId, name };
}

/** Only the workspaces this person may open. Unknown and forbidden names look the same. */
async function visibleWorkspaces(request: Request | undefined, person: SignedIn | null): Promise<(WorkspaceInfo & { may?: WorkspaceRight[]; admins?: string[]; owner?: WorkspaceOwnerName })[]> {
  const workspaces = await listWorkspaces();
  if (!person) return workspaces;
  const current = await signedInPerson(request);
  if (!current || current instanceof Response) return [];
  const entries = listAccessibleWorkspaces(current.accounts, current.principal, workspaces.map(workspace => workspace.name), Date.now());
  if (!Array.isArray(entries)) return [];
  const allowed = new Set(entries.map(entry => entry.workspace));
  const elsewhere: WorkspaceRight[] = [
    ...(hasHostAccess(current.user) ? ['host' as const] : []),
    ...(current.user.role === 'admin' ? ['installation' as const] : []),
  ];
  const admins = current.accounts.users.filter(({ role, disabled }) => role === 'admin' && !disabled).map(({ displayName }) => displayName);
  return workspaces.filter(workspace => allowed.has(workspace.name)).map(workspace => ({
    ...workspace,
    may: [...workspaceActions(current.accounts, current.user, workspace.name), ...elsewhere],
    admins,
    owner: ownerName(current.accounts, current.user.id, workspace.name),
  }));
}

/** Installation-wide discovery; the filesystem remains the source of truth. */
export function GET(): Promise<Response>;
export function GET(request: Request): Promise<Response>;
export async function GET(request: Request = new Request('http://localhost/api/workspaces')) {
  const unavailable = await waitForLayout(request);
  if (unavailable) return unavailable;

  try {
    const person = await signedInPerson(request);
    if (person instanceof Response) return person;
    const workspaces = await visibleWorkspaces(request, person);
    return NextResponse.json({
      workspaces,
      defaultWorkspace: DEFAULT_WORKSPACE,
      ...(person ? { person: person.user.id } : {}),
    });
  } catch (error) {
    log.error('Failed to list workspaces', error);
    // Returning a fabricated default list would invite the client to open a
    // layout whose migration failed. Fail closed and let it retry instead.
    return NextResponse.json(
      { error: 'Workspace storage is temporarily unavailable.' },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
}

export async function POST(request: Request) {
  const unavailable = await waitForLayout(request);
  if (unavailable) return unavailable;
  const body = await requestBody(request);
  if (!body) {
    return NextResponse.json({ error: 'A workspace name is required.' }, { status: 400 });
  }
  try {
    const person = await signedInPerson(request);
    if (person instanceof Response) return person;
    // Multi-user mode (#575): `teamId` creates a workspace the team owns. Team
    // owners and admins may; anyone else is told the team does not exist.
    const teamId = person && typeof body.teamId === 'string' && body.teamId ? body.teamId : undefined;
    if (person && teamId && !mayCreateWorkspaceFor(person.accounts, person.user, { ownerType: 'team', ownerId: teamId })) {
      return NextResponse.json({ error: 'No such team, or you are not one of its owners.' }, { status: 404 });
    }
    const workspace = await createNamedWorkspace(body.name);
    await recordWorkspaceCreated(workspace.name, person?.user.id ?? null, Date.now(), teamId);
    return NextResponse.json(
      { workspace, workspaces: await visibleWorkspaces(request, person) },
      { status: 201 },
    );
  } catch (error) {
    return mutationErrorResponse(error, 'create');
  }
}

export async function PATCH(request: Request) {
  const unavailable = await waitForLayout(request);
  if (unavailable) return unavailable;
  const body = await requestBody(request);
  if (!body) {
    return NextResponse.json(
      { error: 'The current and new workspace names are required.' },
      { status: 400 },
    );
  }
  try {
    const person = await signedInPerson(request);
    if (person instanceof Response) return person;
    const refused = workspaceChangeRefused(person, body.name, Object.prototype.hasOwnProperty.call(body, 'roots'));
    if (refused) return refused;
    const currentName = body.name as string;
    const changesRoots = Object.prototype.hasOwnProperty.call(body, 'roots');
    if (changesRoots) assertWorkspaceRoots(body.roots);
    const { newName = currentName } = body;
    const onlyRoots = changesRoots && body.title === undefined && newName === currentName;
    const renamed = onlyRoots ? { name: currentName } : await renameWorkspace(currentName, body.title ?? newName);
    const workspace = changesRoots
      ? await updateWorkspaceRoots(renamed.name, body.roots)
      : renamed;
    if (changesRoots) {
      runWithWorkspace(workspace.name, () => mcpService.notifyAllRootsChanged());
    }
    return NextResponse.json({ workspace, workspaces: await visibleWorkspaces(request, person) });
  } catch (error) {
    return mutationErrorResponse(error, 'edit');
  }
}

/** Deletes a workspace at once. `/api/workspaces/deleted` brings it back for 30 days. */
export async function DELETE(request: Request) {
  const unavailable = await waitForLayout(request);
  if (unavailable) return unavailable;
  const body = await requestBody(request);
  if (!body) {
    return NextResponse.json({ error: 'A workspace name is required.' }, { status: 400 });
  }
  try {
    const person = await signedInPerson(request);
    if (person instanceof Response) return person;
    const refused = workspaceChangeRefused(person, body.name, false);
    if (refused) return refused;
    const name = body.name as string;
    await deleteWorkspace(name, person?.user.id);
    return NextResponse.json({ deleted: name, workspaces: await visibleWorkspaces(request, person) });
  } catch (error) {
    return mutationErrorResponse(error, 'delete');
  }
}
