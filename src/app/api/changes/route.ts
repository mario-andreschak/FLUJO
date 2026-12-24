import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import {
  createExecutionStream, executionStreamAdmission, executionStreamCapacityResponse, EXECUTION_SSE_HEADERS,
} from '@/backend/execution/flow/engine/executionStream';
import { followChanges } from '@/backend/services/changes/changeFeed';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

/** GET /api/changes: server-sent events that say which parts of the workspace changed, so an open window reads them again only then. */
async function GET_handler(request: NextRequest): Promise<Response> {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;

  const release = executionStreamAdmission.reserve();
  if (!release) return executionStreamCapacityResponse();
  if (!executionEventBus.ensureGlobalProjection()) {
    release();
    return executionStreamCapacityResponse();
  }
  const stream = createExecutionStream(request.signal, release, () => ({ nextSeq: 0 }), followChanges);
  return new Response(stream, { headers: EXECUTION_SSE_HEADERS });
}

export const GET = withWorkspaceRoute(GET_handler);
