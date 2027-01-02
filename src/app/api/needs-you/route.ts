import { withWorkspaceRoute } from '@/app/api/_workspace';
import { matterViewer, mayUseEveryWorkspace } from '@/app/api/needs-you/_viewer';
import { askForMatters } from '@/backend/services/fleet/askForMatters';
import { listMattersOfEveryWorkspace, listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/needs-you/route');

/**
 * GET /api/needs-you
 *
 * Everything that waits for a person, oldest first: questions, forms, approvals and Human
 * steps of every chat, helper, Persona, meeting and automation in this workspace. An id stays
 * the same until its matter ends. Answer one with POST /api/needs-you/{id}. What a Persona
 * asks is only listed for the computer that runs FLUJO, as everywhere.
 *
 * What was deleted although automations or agents need it stands there too, one entry for each such
 * thing, with kind `missing`. So does an AI whose service does not have its model any more.
 *
 * What waits on the linked machines stands in the same list, with `machine`: its name, and `knownAt`
 * when the machine does not answer and this is what it said last. The answer never waits for a
 * machine: they are asked beside it, and `GET /v1/chat/stream` tells what is different. With
 * `machines=none` the list leaves them out, as it does for a linked machine that may not use them.
 * An answer given here that its machine does not have yet leaves the matter in the list, with `answeredAt`.
 *
 * With `workspaces=all`, for somebody who may use every workspace, the list has the matters of all of
 * them. Those outside the default workspace carry `workspace`; answer them with `?workspace=`.
 */
async function GET_handler(request: Request): Promise<Response> {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  try {
    const viewer = await matterViewer(request);
    const { searchParams } = new URL(request.url);
    if (searchParams.get('machines') === 'none') viewer.machines = false;
    const list = searchParams.get('workspaces') === 'all' && await mayUseEveryWorkspace() ? listMattersOfEveryWorkspace : listOpenMatters;
    const matters = await list(viewer);
    if (viewer.machines) askForMatters().catch(error => log.warn('Could not ask the linked machines what waits there', error));
    return Response.json(matters, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    log.error('Could not list what waits for a person', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
