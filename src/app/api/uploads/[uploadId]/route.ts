import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { DiskFullError, discardUpload, isUploadId, receiveUpload, UploadGapError } from '@/backend/services/uploads';
import { assertUnlocked } from '@/utils/encryption/lockGate';

type Params = { params: Promise<{ uploadId: string }> };

const NO_STORE = { 'Cache-Control': 'private, no-store' };

function byteCount(value: string | null): number | undefined {
  const count = Number(value ?? 0);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/**
 * PUT /api/uploads/{uploadId}?offset=<first byte of this part>&size=<bytes of the whole file>
 * Body: the bytes of one part. A file of any size comes in parts, one after the
 * other; the other routes then take it by its id. Answers with how many bytes
 * have arrived. 409: go on at `received`. 507: the disk has too little room.
 */
async function PUT_handler(request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { uploadId } = await params;
  const query = new URL(request.url).searchParams;
  const offset = byteCount(query.get('offset'));
  const totalBytes = byteCount(query.get('size'));
  if (!isUploadId(uploadId) || offset === undefined || totalBytes === undefined) {
    return NextResponse.json({ error: 'Send a UUID, and offset and size as whole numbers.' }, { status: 400, headers: NO_STORE });
  }
  try {
    return NextResponse.json({ received: await receiveUpload(uploadId, request.body, { offset, totalBytes }) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof UploadGapError) {
      return NextResponse.json({ error: error.message, received: error.received }, { status: 409, headers: NO_STORE });
    }
    if (error instanceof DiskFullError) {
      return NextResponse.json({ error: error.message, freeBytes: error.freeBytes, neededBytes: error.neededBytes }, { status: 507, headers: NO_STORE });
    }
    throw error;
  }
}

/** DELETE /api/uploads/{uploadId}: the file is not needed any more. */
async function DELETE_handler(_request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { uploadId } = await params;
  if (isUploadId(uploadId)) await discardUpload(uploadId);
  return new NextResponse(null, { status: 204 });
}

export const PUT = withWorkspaceRoute(PUT_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
