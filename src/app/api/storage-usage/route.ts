import { withWorkspaceRoute } from '@/app/api/_workspace';
import { storageUsage, tidyUp } from '@/backend/services/storageCare';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

/** How many bytes each kind of thing in this workspace uses, and how much room the disk has. */
async function GET_handler(request: Request): Promise<Response> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  return Response.json(await storageUsage(), NO_STORE);
}

/** Tidy up now: remove what deleted chats left behind and nothing mentions any more. Answers how much that freed. */
async function POST_handler(request: Request): Promise<Response> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  return Response.json(await tidyUp(), NO_STORE);
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
