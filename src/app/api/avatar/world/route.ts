import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { getAvatarWorldSnapshot, KINDS_IN_WORLD, thingsInWorld } from '@/backend/services/avatar/worldSnapshot';

export const runtime = 'nodejs';
async function GET_handler(request: Request) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked(); if (locked) return locked;
  const asked = new URL(request.url).searchParams.get('kind');
  const kind = KINDS_IN_WORLD.find(one => one === asked);
  if (asked !== null && !kind) return Response.json({ error: 'There is no such kind of thing.' }, { status: 400 });
  return Response.json(kind ? { objects: await thingsInWorld(kind) } : await getAvatarWorldSnapshot(), { headers: { 'Cache-Control': 'no-store' } });
}
export const GET = withWorkspaceRoute(GET_handler);
