import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { currentChatAttachmentLimits, machineAttachmentDefaults } from '@/backend/services/chatAttachments/limits';
import { prepareUploadedAttachment } from '@/backend/services/chatAttachments/prepare';
import { DiskFullError, isUploadId, uploadedFile } from '@/backend/services/uploads';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/chat/attachments/route');

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * GET /api/chat/attachments
 * The attachment limits in force, and the defaults this computer would use.
 */
async function GET_handler() {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const limits = await currentChatAttachmentLimits();
  return NextResponse.json({ limits, defaults: machineAttachmentDefaults() }, { headers: NO_STORE });
}

/**
 * POST /api/chat/attachments?upload=<upload id>&name=<file name>&type=<MIME type>
 * Turns an uploaded document, archive, PDF or unusual image into something a
 * model can read (#1224). Always answers with what the chat should attach,
 * including a note when the file cannot be read, so a file is never dropped
 * without a word.
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const url = new URL(request.url);
  const name = url.searchParams.get('name')?.trim() || 'attachment';
  const mimeType = url.searchParams.get('type')?.trim() || undefined;
  const uploadId = url.searchParams.get('upload');
  if (!isUploadId(uploadId)) {
    return NextResponse.json({ error: 'Upload the file first and send its id.' }, { status: 400, headers: NO_STORE });
  }
  try {
    const prepared = await prepareUploadedAttachment({ uploadId, name, mimeType, limits: await currentChatAttachmentLimits() });
    return NextResponse.json(prepared, { headers: NO_STORE });
  } catch (error) {
    const note = error instanceof DiskFullError
      ? { code: 'disk-full', values: { free: error.freeBytes } }
      : { code: 'failed', values: { reason: 'damaged' } };
    if (note.code === 'failed') log.warn('Chat attachment preparation failed', error);
    const original = await uploadedFile(uploadId).catch(() => undefined);
    return NextResponse.json({ kind: 'note', note, ...(original ? { stored: [{ uploadId }] } : {}) }, { headers: NO_STORE });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
