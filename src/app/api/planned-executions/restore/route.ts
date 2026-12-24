import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { getSchedulerService } from '@/backend/services/scheduler';
import { json } from '../_helpers';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';

async function POST_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const notLocal = assertLocalRequest(request, { strictLoopback: true });
  if (notLocal) return notLocal;
  const body = await readJsonBodyOr(request, null);
  if (!body || typeof body.undoId !== 'string') {
    return json({ error: 'Expected an Undo id.' }, 400);
  }
  const result = await getSchedulerService().restoreDeleted(body.undoId);
  if (!result.success || !result.execution) {
    return json({ error: result.error ?? 'Nothing to restore' }, 404);
  }
  return json({ execution: result.execution }, 200);
}

export const POST = withWorkspaceRoute(POST_handler);
