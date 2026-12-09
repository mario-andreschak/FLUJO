import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { signOutAntigravity } from '@/backend/services/model/adapters/antigravityAcpSignIn';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedInsideExtension, signInFailure, signInReply } from '../_shared';

export const dynamic = 'force-dynamic';

/** Signs Antigravity on this computer out of Google through agy's own logout. */
async function POST_handler(_request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedInsideExtension();
  if (refused) return refused;
  try {
    return signInReply(await signOutAntigravity());
  } catch (error) {
    return signInFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
