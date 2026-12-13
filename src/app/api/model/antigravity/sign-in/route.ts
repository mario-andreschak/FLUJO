import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { startAntigravitySignIn } from '@/backend/services/model/adapters/antigravityAcpSignIn';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedInsideExtension, refusedOnHostedCustomer, signInFailure, signInReply } from '../_shared';

export const dynamic = 'force-dynamic';

/** Starts Google sign-in through agy: answers with Google's link, or that agy is already signed in. */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedInsideExtension() ?? refusedOnHostedCustomer();
  if (refused) return refused;
  try {
    return signInReply(await startAntigravitySignIn(request.signal));
  } catch (error) {
    return signInFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
