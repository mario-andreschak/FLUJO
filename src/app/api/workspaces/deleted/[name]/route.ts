import { NextResponse } from 'next/server';
import { workspaceActions } from '@/backend/services/accounts/access';
import { deletedWorkspaces, deleteWorkspaceForGood, restoreWorkspace } from '@/backend/services/workspace/workspaceDeletion';
import { workspaceExists } from '@/utils/workspace';
import type { GoneWorkspace } from '@/shared/types/gone';
import { mutationErrorResponse, signedInPerson, waitForLayout, workspaceChangeRefused, type SignedIn } from '../../_access';

// FLUJO_INSTALLATION_WIDE_ROUTE: a deleted workspace is not selected by anybody.

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ name: string }> };

const notThere = () => NextResponse.json({ error: 'No workspace of this name was deleted.' }, { status: 404 });

async function answer(
  request: Request, { params }: RouteContext, action: string, act: (name: string, person: SignedIn | null) => Promise<Response>,
): Promise<Response> {
  const unavailable = await waitForLayout(request);
  if (unavailable) return unavailable;
  try {
    const person = await signedInPerson(request);
    return person instanceof Response ? person : await act((await params).name, person);
  } catch (error) {
    return mutationErrorResponse(error, action);
  }
}

/** GET /api/workspaces/deleted/[name] -> `GoneWorkspace`, for a window that is still open in it. `trashId` is there for who may bring it back. */
export const GET = (request: Request, context: RouteContext) => answer(request, context, 'find', async (name, person) => {
  const deleted = (await deletedWorkspaces()).find(({ itemId }) => itemId === name);
  if (!deleted || (person && workspaceActions(person.accounts, person.user, name).length === 0)) return notThere();
  const { id, label, expiresAt } = deleted;
  return NextResponse.json({
    name: label, keptUntil: expiresAt, ...(workspaceChangeRefused(person, name, false) ? {} : { trashId: id }),
  } satisfies GoneWorkspace);
});

/** POST /api/workspaces/deleted/[name]: brings it back as it was. One that is back already is fine too. */
export const POST = (request: Request, context: RouteContext) => answer(request, context, 'restore', async (name, person) => {
  const refused = workspaceChangeRefused(person, name, false);
  if (refused) return refused;
  await restoreWorkspace(name);
  return await workspaceExists(name) ? NextResponse.json({ ok: true }) : notThere();
});

/** DELETE /api/workspaces/deleted/[name]: removes it for good. */
export const DELETE = (request: Request, context: RouteContext) => answer(request, context, 'delete', async (name, person) => {
  const refused = workspaceChangeRefused(person, name, false);
  if (refused) return refused;
  return await deleteWorkspaceForGood(name) ? NextResponse.json({ ok: true }) : notThere();
});
