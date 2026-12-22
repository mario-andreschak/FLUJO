import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { readModelTurnMedia } from '@/backend/execution/flow/modelTurnArchive';
import { MODEL_TURN_ARCHIVE_READ_LIMITS, ModelTurnArchiveReadError } from '@/backend/execution/flow/modelTurnArchiveReadBudget';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { contentDisposition } from '@/shared/contentDisposition';

const SAFE_ARCHIVE_ID = /^[A-Za-z0-9_-]+$/;

const ACTIVE_DOCUMENT_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/xml',
  'application/xml',
  'text/xsl',
  'application/xslt+xml',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'application/x-shockwave-flash',
  'multipart/x-mixed-replace',
  'message/rfc822',
  'application/x-msdownload',
]);

function dispositionModeForMimeType(mimeType: string): 'inline' | 'attachment' {
  const essence = mimeType.split(';', 1)[0].trim().toLowerCase();
  if (ACTIVE_DOCUMENT_MIMES.has(essence) || essence.endsWith('+xml')) {
    return 'attachment';
  }
  return 'inline';
}

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string; dispatchId: string; mediaId: string }> },
): Promise<Response> {
  const lock = await assertUnlocked({ openai: true });
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId, dispatchId, mediaId } = await params;
  if (
    !conversationId || !SAFE_ARCHIVE_ID.test(conversationId)
    || !dispatchId || !SAFE_ARCHIVE_ID.test(dispatchId)
    || !mediaId || !SAFE_ARCHIVE_ID.test(mediaId)
  ) {
    return NextResponse.json({ error: 'Invalid archived media identifier' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!(await loadConversationStateReadOnly(conversationId))) {
    return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
  }
  let media: Awaited<ReturnType<typeof readModelTurnMedia>>;
  try {
    media = await readModelTurnMedia(conversationId, dispatchId, mediaId, request.signal);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Unsafe ')) {
      return NextResponse.json({ error: 'Invalid archived media identifier' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    if (!(error instanceof ModelTurnArchiveReadError)) throw error;
    return NextResponse.json({ error: error.message, code: error.code, limits: MODEL_TURN_ARCHIVE_READ_LIMITS }, {
      status: error.status,
      headers: { 'Cache-Control': 'no-store', ...(error.status === 429 ? { 'Retry-After': '1' } : {}) },
    });
  }
  if (!media) return NextResponse.json({ error: 'Archived media not found' }, { status: 404 });

  return new Response(new Uint8Array(media.bytes), {
    headers: {
      'Content-Type': media.descriptor.mimeType,
      'Content-Length': String(media.bytes.byteLength),
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': contentDisposition(
        dispositionModeForMimeType(media.descriptor.mimeType),
        media.descriptor.filename ?? mediaId,
      ),
    },
  });
}

export const GET = withWorkspaceRoute(GET_handler);

