import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { modelService } from '@/backend/services/model';
import { checkKey } from '@/backend/services/model/keyCheck';
import { isKeyService } from '@/shared/types/model/keyCheck';
import { propertyOf } from '@/shared/utils/records';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

/**
 * `{ service, apiKey }`: whether the service knows the key, and which AIs it can use. Saves nothing.
 * `{ modelId }`: what the service says about the saved key of that AI.
 */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const modelId = propertyOf(body.value, 'modelId');
  if (typeof modelId === 'string') {
    return Response.json({ answer: await modelService.checkSavedKey(modelId, request.signal) }, { headers });
  }
  const service = propertyOf(body.value, 'service');
  const apiKey = propertyOf(body.value, 'apiKey');
  if (!isKeyService(service) || typeof apiKey !== 'string' || !apiKey.trim()) {
    return Response.json({ error: 'Send the service and its key.' }, { status: 400 });
  }
  const checked = await checkKey(service, apiKey.trim(), request.signal);
  return Response.json(checked, { headers });
}

export const POST = withWorkspaceRoute(POST_handler);
