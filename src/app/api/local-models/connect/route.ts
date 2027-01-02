import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { connectLocalAi } from '@/backend/services/ollama/connect';
import { sanitizeModelForFrontend } from '@/app/api/model/frontend-model-adapter';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/local-models/connect/route');

export const runtime = 'nodejs';

const MODEL_NAME = /^[a-zA-Z0-9._:/-]{1,200}$/;

/**
 * POST /api/local-models/connect { model } puts an installed model into the list of AI models, with the whole context
 * FLUJO works with, and answers with it. Downloads nothing.
 */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { model } = (body.value ?? {}) as { model?: unknown };
  if (typeof model !== 'string' || !MODEL_NAME.test(model)) {
    return NextResponse.json({ error: 'Missing or invalid model name' }, { status: 400 });
  }
  try {
    return NextResponse.json(sanitizeModelForFrontend(await connectLocalAi(model)));
  } catch (error) {
    log.warn('A local model could not be connected', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
