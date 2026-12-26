import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { chatGptSignInNow, leaveChatGptSignIn } from '@/backend/services/model/adapters/codexSignIn';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { signInAnswer, whyNoSignIn } from '../../_shared';

export const dynamic = 'force-dynamic';

type SignInContext = { params: Promise<{ id: string }> };

/** How far a sign-in with ChatGPT is. */
async function GET_handler(_request: NextRequest, { params }: SignInContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return await whyNoSignIn() ?? signInAnswer(chatGptSignInNow((await params).id));
}

/** The window that started or joined it does not wait any more. The last one ends it. */
async function DELETE_handler(_request: NextRequest, { params }: SignInContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = await whyNoSignIn();
  if (refused) return refused;
  await leaveChatGptSignIn((await params).id);
  return signInAnswer({ left: true });
}

export const GET = withWorkspaceRoute(GET_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
