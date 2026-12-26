import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { isDiskFull } from '@/backend/services/backups/layout';
import { listBringingIn, mayBringBackBackups, startBringingIn } from '@/backend/services/otherChats';
import { isUploadId, uploadedFile } from '@/backend/services/uploads';
import type { BringingInNow } from '@/shared/types/broughtChats';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/** GET /api/chat-imports: the chats this person brings in or brought in from other apps, how far that is, and whether a backup may be brought back. */
async function GET_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const now: BringingInNow = { imports: await listBringingIn(), mayBringBackBackups: await mayBringBackBackups() };
  return NextResponse.json(now, { headers: NO_STORE });
}

/**
 * POST /api/chat-imports with { uploadId, fileName }: brings in the chats of an export of ChatGPT, of Claude or of FLUJO.
 * Answers at once with 202; the work goes on by itself, also after a restart.
 */
async function POST_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { uploadId, fileName } = body.value;
  if (!isUploadId(uploadId) || !await uploadedFile(uploadId)) {
    return NextResponse.json(refusal('file-gone', 'This file is not there any more.'), { status: 404, headers: NO_STORE });
  }
  try {
    const started = await startBringingIn({ uploadId, fileName: typeof fileName === 'string' ? fileName : '' });
    return NextResponse.json({ import: started }, { status: 202, headers: NO_STORE });
  } catch (error) {
    if (!isDiskFull(error)) throw error;
    return NextResponse.json({ error: 'There is not enough free space on the disk.' }, { status: 507, headers: NO_STORE });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
