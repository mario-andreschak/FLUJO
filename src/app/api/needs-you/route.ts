import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { listOpenMatters } from '@/backend/services/pendingInputs/openMatters';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/needs-you/route');

/**
 * GET /api/needs-you
 *
 * Everything that waits for a person, oldest first: questions, forms, approvals and Human
 * steps of every chat, helper, Persona, meeting and automation in this workspace. An id stays
 * the same until its matter ends. Answer one with POST /api/needs-you/{id}.
 */
async function GET_handler(request: Request): Promise<Response> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request, { strictLoopback: true });
  if (notLocal) return notLocal;
  try {
    return Response.json({ matters: await listOpenMatters() }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Could not list what waits for a person', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
