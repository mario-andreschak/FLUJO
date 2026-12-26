import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { leaveChatGptSignIn, startChatGptSignIn } from '@/backend/services/model/adapters/codexSignIn';
import { propertyOf } from '@/shared/utils/records';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { signInAnswer, whyNoSignIn } from '../_shared';

export const dynamic = 'force-dynamic';

/** `{ way }`: lets Codex sign in to ChatGPT. Answers with the page to open, and the code to type there where one is needed. */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = await whyNoSignIn();
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const way = propertyOf(body.value, 'way');
  if (way !== 'browser' && way !== 'code') return signInAnswer({ error: 'Send the way to sign in: "browser" or "code".' }, 400);
  const started = await startChatGptSignIn(way);
  if (request.signal.aborted) await leaveChatGptSignIn(started.id);
  return signInAnswer(started);
}

export const POST = withWorkspaceRoute(POST_handler);
