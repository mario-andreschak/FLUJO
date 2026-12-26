import { NextResponse } from 'next/server';
import { deletedWorkspaces } from '@/backend/services/workspace/workspaceDeletion';
import { mutationErrorResponse, signedInPerson, waitForLayout, workspaceChangeRefused } from '../_access';

// FLUJO_INSTALLATION_WIDE_ROUTE: a deleted workspace is not selected by anybody.

export const dynamic = 'force-dynamic';

/** GET /api/workspaces/deleted -> `TrashEntry[]`: what this person can bring back, the newest first. */
export async function GET(request: Request): Promise<Response> {
  const unavailable = await waitForLayout(request);
  if (unavailable) return unavailable;
  try {
    const person = await signedInPerson(request);
    if (person instanceof Response) return person;
    return NextResponse.json((await deletedWorkspaces()).filter(({ itemId }) => !workspaceChangeRefused(person, itemId, false)));
  } catch (error) {
    return mutationErrorResponse(error, 'list');
  }
}
