import { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readAppParts } from '@/backend/services/referenceSearch/readAppParts';
import { createJsonEventStreamResponse } from '@/backend/utils/jsonEventStream';
import type { AppParts } from '@/shared/types/referenceSearch';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

/**
 * The tools and resources of the apps that are connected. Answers with one JSON line per app (`AppParts`), in the order
 * in which the apps answer, so a slow one keeps nobody waiting.
 */
async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  return createJsonEventStreamResponse<AppParts>(readAppParts, () => ({ app: '', parts: [] }), { signal: request.signal });
}

export const GET = withWorkspaceRoute(GET_handler);
