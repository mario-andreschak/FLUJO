import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { cancelWaitingResponse } from '../../cancelResponse';
import { compatibilityErrorResponse } from '../../../_errors';

type Params = { params: Promise<{ responseId: string }> };

/** Cancels a response that waits for its caller's tool results or a person's approval (#1954). */
async function POST_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  return cancelWaitingResponse(request, (await params).responseId);
}

const POST_workspaceRoute = withWorkspaceRoute(POST_handler);
export async function POST(request: Request, context: Params): Promise<Response> {
  return compatibilityErrorResponse(request, await POST_workspaceRoute(request, context));
}
