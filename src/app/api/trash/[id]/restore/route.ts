import { withWorkspaceRoute } from '@/app/api/_workspace';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import type { NextRequest } from 'next/server';

type RouteContext = { params: Promise<{ id: string }> };

async function POST_handler(_request: NextRequest, { params }: RouteContext) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const { id } = await params;
  const restored = await restoreDeletedEntity(id);
  if (!restored) return Response.json({ error: 'Deleted item not found' }, { status: 404 });
  return Response.json({ restored: true, item: restored });
}

export const POST = withWorkspaceRoute(POST_handler);
