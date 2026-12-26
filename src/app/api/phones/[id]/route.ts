import { withWorkspaceRoute } from '@/app/api/_workspace';
import { removePhone } from '@/backend/services/phones';
import { personNow } from '@/backend/services/phones/whoHears';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedForPhones } from '../_shared';

export const runtime = 'nodejs';

/** Ends the messages to one phone. */
async function DELETE_handler(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedForPhones(request);
  if (refused) return refused;
  await removePhone((await params).id, personNow());
  return new Response(null, { status: 204 });
}

export const DELETE = withWorkspaceRoute(DELETE_handler);
