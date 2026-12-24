import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { copyRunResourceToConversation, fileFromPerson, listRunResources, writeRunResource } from '@/backend/services/runResources';
import { isUploadId, uploadPath } from '@/backend/services/uploads';
import { readJsonBody } from '@/utils/http/jsonBody';
import { isRunResourceIndexPressureError } from '@/backend/services/runResources/indexCache';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { assertLocalRequest } from '@/utils/http/localRequest';

const log = createLogger('app/v1/chat/conversations/[conversationId]/resources/route');

/**
 * List the run-scoped resources captured for a conversation (Tier 3 data
 * flow): auto-captured tool results, `captureResource` node outputs, and
 * tracked resource links — each with producedBy/readBy lineage. Consumed by
 * the debugger's run-data panel; the artifacts themselves are read through
 * the internal "flujo" MCP server (resources/read).
 */
async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;

  const { conversationId } = await params;
  if (!conversationId) {
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  const state = await loadConversationState(conversationId);
  if (!state || isPersonaOwnedConversationState(state)) {
    const notLocal = assertLocalRequest(request);
    if (notLocal) return notLocal;
  }

  try {
    const resources = await listRunResources(conversationId);
    return NextResponse.json({ resources });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    if (isRunResourceIndexPressureError(error)) {
      return NextResponse.json({ error: error.message, code: error.code, retryable: true },
        { status: 503, headers: { 'Retry-After': '1' } });
    }
    // An unsafe id is a client error, not a server one.
    if (error instanceof Error && error.message.startsWith('Unsafe run-resource')) {
      return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
    }
    log.error('Error listing run resources', { conversationId, error });
    return NextResponse.json({ error: 'Internal server error listing run resources' }, { status: 500 });
  }
}

async function copyOfFile(conversationId: string, uri: string) {
  const file = await fileFromPerson(uri);
  if (!file) return null;
  return copyRunResourceToConversation({ uri, conversationId, name: file.name, idempotencyKey: uri, producedBy: { source: 'user-input' } });
}

/**
 * Keeps an uploaded file with a chat, for as long as the chat exists. The
 * answer's `uri` is the address `read_resource` takes; the file may be sent
 * before the first message has created the chat. Asking again gives the same
 * answer.
 * Body: { uploadId, name, mimeType?, text? }; `text` marks UTF-8 text.
 * Or { copyOf }: the address of a file a person added to another chat, which
 * this one is a copy of.
 */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId } = await params;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { uploadId, copyOf, name, mimeType, text } = json.value as Record<string, unknown>;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(conversationId) || !(isUploadId(uploadId) || typeof copyOf === 'string')) {
    return NextResponse.json({ error: 'Send the id of an uploaded file.' }, { status: 400 });
  }
  const stored = typeof copyOf === 'string' ? await copyOfFile(conversationId, copyOf) : await writeRunResource({
    conversationId,
    name: `${typeof name === 'string' && name.trim() ? name.trim() : 'attachment'} (${String(uploadId).slice(0, 8)})`,
    mimeType: typeof mimeType === 'string' ? mimeType : undefined,
    kind: text === true ? 'text' : 'blob',
    data: { file: uploadPath(String(uploadId)), id: String(uploadId) },
    producedBy: { source: 'user-input' },
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stored) return NextResponse.json({ error: 'This file is not here any more.' }, { status: 404 });
  if ('skipped' in stored) return NextResponse.json({ error: 'The file could not be kept.' }, { status: 500 });
  return NextResponse.json({ uri: stored.uri });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
