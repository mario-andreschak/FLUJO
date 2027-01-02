import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readListOrders, saveListOrder } from '@/backend/services/listOrder';
import { isOrderedList, listOrderFrom } from '@/shared/types/listOrder';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

/** In which order people put the agents, automations, apps and machines of this workspace. */
async function GET_handler(_request: Request) {
  return await assertUnlocked() ?? Response.json(await readListOrders(), { headers: { 'Cache-Control': 'no-store' } });
}

/** Saves the whole order of one list: `{ list, order, folders? }`. */
async function PUT_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { list } = body.value;
  const order = listOrderFrom(body.value);
  if (!isOrderedList(list) || !order) {
    return Response.json({ error: 'Send list (agents, automations, apps or machines) and order (the ids from the first to the last).' }, { status: 400 });
  }
  return Response.json(await saveListOrder(list, order));
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
