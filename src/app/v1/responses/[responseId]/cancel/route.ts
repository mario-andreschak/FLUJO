import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { cancelWaitingResponse } from '../../cancelResponse';

type Params = { params: Promise<{ responseId: string }> };

/** Cancels a response that waits for its caller's tool results or a person's approval (#1954). */
async function POST_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  return cancelWaitingResponse(request, (await params).responseId);
}

export const POST = withWorkspaceRoute(POST_handler);
