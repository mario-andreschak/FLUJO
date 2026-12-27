import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { answerChatRequest } from '@/backend/execution/flow/chatRequestError';
import { readAttachment } from '@/backend/services/chatAttachments/readAttachment';
import { discardUpload, isUploadId, receiveUpload, uploadedFile, uploadPath } from '@/backend/services/uploads';
import { storedFileHeaders } from '@/shared/contentDisposition';
import type { FileReference } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusal } from '@/shared/refusal';

type Context = { params: Promise<{ id: string }> };

const describedBy = (request: NextRequest) => ({
  name: request.nextUrl.searchParams.get('name')?.trim() || 'attachment',
  mimeType: request.nextUrl.searchParams.get('type')?.trim() || undefined,
});

/**
 * PUT /api/chat/attachments/<id>?name=<file name>&type=<MIME type>
 * Body: the file's bytes, or none when they came in parts through /api/uploads/<id>. The page makes the id, so a file
 * that is sent again is the same file. The answer names the file for the message it goes along with, and says what the
 * AI gets of it.
 */
async function PUT_handler(request: NextRequest, { params }: Context) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const { id } = await params;
  if (!isUploadId(id)) return NextResponse.json({ error: 'The id of a file is a UUID in small letters.' }, { status: 400 });
  const { name, mimeType } = describedBy(request);
  return answerChatRequest(async () => {
    const size = await receiveUpload(id, request.body);
    const { attachment: { note }, wholeText } = await readAttachment({ id, name, mimeType, path: uploadPath(id), size });
    if (wholeText) await discardUpload(wholeText);
    const query = new URLSearchParams({ name, ...(mimeType ? { type: mimeType } : {}) });
    const file: FileReference = { id, name, size, mimeType, href: `/api/chat/attachments/${id}?${query}`, note };
    return NextResponse.json(file);
  });
}

/** GET /api/chat/attachments/<id>: a file that is not sent yet. After that it is a file of its chat. */
async function GET_handler(request: NextRequest, { params }: Context) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const { id } = await params;
  const file = isUploadId(id) ? await uploadedFile(id) : undefined;
  if (!file) return NextResponse.json(refusal('file-gone', 'This file is not here any more.'), { status: 404 });
  const { name, mimeType } = describedBy(request);
  return new NextResponse(Readable.toWeb(createReadStream(file.path)) as ReadableStream, {
    headers: {
      ...storedFileHeaders(mimeType, name),
      'Content-Length': String(file.size),
      'Cache-Control': 'private, no-store',
    },
  });
}

export const PUT = withWorkspaceRoute(PUT_handler);
export const GET = withWorkspaceRoute(GET_handler);
