import { withWorkspaceRoute } from '@/app/api/_workspace';
import { bringBackDefaultFlujoAgent, DEFAULT_FLUJO_AGENT_ID } from '@/backend/services/flow/defaultAgent';
import { flowService } from '@/backend/services/flow';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { json } from '../_helpers';

/** GET /api/flow/built-in: whether FLUJO's own agent, which answers questions about FLUJO, is deleted. */
async function GET_handler() {
  const locked = await assertUnlocked();
  return locked ?? json({ isDeleted: !await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID) }, 200);
}

/** POST /api/flow/built-in: brings FLUJO's own agent back out of the trash, or makes it anew when the trash let go of it. */
async function POST_handler() {
  const locked = await assertUnlocked();
  if (locked) return locked;
  await bringBackDefaultFlujoAgent();
  return json({ isDeleted: false }, 200);
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
