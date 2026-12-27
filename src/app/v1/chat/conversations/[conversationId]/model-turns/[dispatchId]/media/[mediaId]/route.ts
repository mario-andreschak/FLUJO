import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadConversationMetadataReadOnly } from '@/backend/execution/flow/loadConversationState';
import { readModelTurnMedia } from '@/backend/execution/flow/modelTurnArchive';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { storedFileHeaders } from '@/shared/contentDisposition';
import { refusal } from '@/shared/refusal';

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string; dispatchId: string; mediaId: string }> },
): Promise<Response> {
  const lock = await assertUnlocked({ openai: true });
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId, dispatchId, mediaId } = await params;
  if (!(await loadConversationMetadataReadOnly(conversationId))) {
    return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  }
  const media = await readModelTurnMedia(conversationId, dispatchId, mediaId, request.signal);
  if (!media) return NextResponse.json({ error: 'Archived media not found' }, { status: 404 });

  return new Response(media.bytes, {
    headers: {
      ...storedFileHeaders(media.descriptor.mimeType, media.descriptor.filename || mediaId),
      'Content-Length': String(media.byteLength),
      'Cache-Control': 'private, max-age=31536000, immutable',
    },
  });
}

export const GET = withWorkspaceRoute(GET_handler);

