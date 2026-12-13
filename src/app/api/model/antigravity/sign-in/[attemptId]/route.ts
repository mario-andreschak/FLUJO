import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { cancelAntigravitySignIn, finishAntigravitySignIn } from '@/backend/services/model/adapters/antigravityAcpSignIn';
import { ANTIGRAVITY_SIGN_IN_FINISH_MAX_BYTES } from '@/shared/types/model/antigravitySignInFlow';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readBoundedBody } from '@/utils/http/boundedBody';
import { refusedInsideExtension, refusedOnHostedCustomer, signInFailure, signInReply } from '../../_shared';

export const dynamic = 'force-dynamic';

type AttemptContext = { params: Promise<{ attemptId: string }> };

/** `{ code? }`: the code from the Antigravity page or its address. Too large, not JSON or a code that is not text: `undefined`. */
async function readFinishBody(request: Request): Promise<{ code?: string } | undefined> {
  try {
    const bytes = await readBoundedBody(request, ANTIGRAVITY_SIGN_IN_FINISH_MAX_BYTES);
    if (!bytes.length) return {};
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
    const { code } = body as { code?: unknown };
    if (code !== undefined && typeof code !== 'string') return undefined;
    return { code };
  } catch {
    return undefined;
  }
}

/** Finishes signing in: hands the pasted code to agy, or waits for agy after a sign-in in a browser on this computer. */
async function POST_handler(request: NextRequest, { params }: AttemptContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedInsideExtension() ?? refusedOnHostedCustomer();
  if (refused) return refused;
  const body = await readFinishBody(request);
  if (!body) return signInReply({ error: 'Send at most the code from the Antigravity page.', code: 'sign_in_code_invalid' }, 400);
  try {
    return signInReply(await finishAntigravitySignIn((await params).attemptId, body.code));
  } catch (error) {
    return signInFailure(error);
  }
}

/** Cancels a sign-in attempt. */
async function DELETE_handler(_request: NextRequest, { params }: AttemptContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedInsideExtension();
  if (refused) return refused;
  try {
    return signInReply(await cancelAntigravitySignIn((await params).attemptId));
  } catch (error) {
    return signInFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
