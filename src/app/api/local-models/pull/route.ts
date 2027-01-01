import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest, NextResponse } from 'next/server';
import { createNdjsonStreamResponse } from '@/backend/utils/ndjsonStream';
import { formatPullProgress } from '@/backend/services/ollama';
import { connectLocalAi } from '@/backend/services/ollama/connect';
import { loadLocalAi, stopLoading } from '@/backend/services/ollama/loading';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

const MODEL_NAME = /^[a-zA-Z0-9._:/-]{1,200}$/;

async function modelOf(request: NextRequest): Promise<string | Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { model } = (body.value ?? {}) as { model?: unknown };
  const name = typeof model === 'string' ? model.trim() : '';
  return MODEL_NAME.test(name) ? name : NextResponse.json({ error: 'Missing or invalid model name' }, { status: 400 });
}

/**
 * POST /api/local-models/pull { model } loads an AI in Ollama and streams how far it is as NDJSON
 * {@link import('@/shared/types/streaming').CommandStreamEvent}s. The loading goes on when the reader leaves, and asking
 * again joins it. The AI is connected at the end. Loading touches no secrets, so it needs no unlocked FLUJO.
 */
async function POST_handler(request: NextRequest) {
  const model = await modelOf(request);
  if (typeof model !== 'string') return model;

  return createNdjsonStreamResponse(async (emit, signal) => {
    emit({ type: 'status', phase: 'running', message: `Pulling ${model}…` });
    try {
      await loadLocalAi(model, connectLocalAi, ({ loadedBytes, totalBytes }, line) => {
        emit(line.error ? { type: 'stderr', data: line.error } : { type: 'stdout', data: formatPullProgress(line) });
        if (totalBytes) emit({ type: 'progress', loadedBytes, totalBytes });
      }, signal);
    } catch (error) {
      emit({ type: 'result', success: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    emit({ type: 'result', success: true, commandOutput: `Pulled ${model}` });
  }, { signal: request.signal });
}

/** DELETE /api/local-models/pull { model } stops the loading. Ollama keeps what has arrived for the next time. */
async function DELETE_handler(request: NextRequest) {
  const model = await modelOf(request);
  if (typeof model !== 'string') return model;
  stopLoading(model);
  return NextResponse.json({ success: true });
}

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
