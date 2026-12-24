import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listTrash } from '@/backend/services/trash';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import type { NextRequest } from 'next/server';

async function GET_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const kind = request.nextUrl.searchParams.get('kind')?.trim() || undefined;
  return Response.json(await listTrash({ kind, parentId: null }));
}

export const GET = withWorkspaceRoute(GET_handler);
