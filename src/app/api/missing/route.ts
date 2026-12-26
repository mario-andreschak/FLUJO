import { withWorkspaceRoute } from '@/app/api/_workspace';
import { goneIfNotHere } from '@/backend/services/missing/goneThings';
import { GONE_KINDS, type GoneKind } from '@/shared/types/gone';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import type { NextRequest } from 'next/server';

const isGoneKind = (kind: string | null): kind is GoneKind => GONE_KINDS.some(known => known === kind);

/**
 * GET /api/missing?kind=agent&id=…&id=…: which of these are not here. Each says how it was called last and, while
 * "Recently deleted" still has it, what brings it back.
 */
async function GET_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const kind = request.nextUrl.searchParams.get('kind');
  const ids = request.nextUrl.searchParams.getAll('id').filter(Boolean);
  if (!isGoneKind(kind) || !ids.length) return Response.json({ error: `Name the thing by its kind (${GONE_KINDS.join(', ')}) and its id.` }, { status: 400 });
  const refused = kind === 'memory' ? assertLocalRequest(request) : null;
  if (refused) return refused;
  const gone = await Promise.all(ids.map(id => goneIfNotHere(kind, id)));
  return Response.json({ gone: gone.filter(thing => thing !== undefined) });
}

export const GET = withWorkspaceRoute(GET_handler);
