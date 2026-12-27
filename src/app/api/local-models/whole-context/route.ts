import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { findOllama, withWholeContext } from '@/backend/services/ollama';
import { roomForAis } from '@/backend/services/ollama/capability';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { isOnThisComputer } from '@/utils/paths';

const log = createLogger('app/api/local-models/whole-context/route');

export const runtime = 'nodejs';

const MODEL_NAME = /^[a-zA-Z0-9._:/-]{1,200}$/;

/**
 * POST /api/local-models/whole-context { model } makes an installed model start with the whole context FLUJO works
 * with and answers with the name to use from then on, and with `passedOnTo` when Ollama lets another host answer. Downloads
 * nothing.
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
    const url = await findOllama();
    return NextResponse.json({ ...await withWholeContext(url, model, isOnThisComputer(url) ? await roomForAis() : undefined), url });
  } catch (error) {
    log.warn('A local model could not be prepared', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
