import { withWorkspaceRoute } from '@/app/api/_workspace';
import { removePhone } from '@/backend/services/phones';
import { personNow } from '@/backend/services/phones/whoHears';
import { refusedForPhones } from '../_shared';

export const runtime = 'nodejs';

/** Ends the messages to one phone. */
async function DELETE_handler(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = await refusedForPhones(request);
  if (refused) return refused;
  await removePhone((await params).id, personNow());
  return new Response(null, { status: 204 });
}

export const DELETE = withWorkspaceRoute(DELETE_handler);
