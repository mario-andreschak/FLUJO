import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { chatOfFiles, type FilesOfChatParams } from '../chatOfFiles';
import { assertInReach } from '@/backend/services/earlierFiles/changedFiles';
import { askEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { classifyAttachment } from '@/shared/chatAttachments/formats';
import { storedFileHeaders } from '@/shared/contentDisposition';
import { refusal } from '@/shared/refusal';
import { assertUnlocked } from '@/utils/encryption/lockGate';

/** A file the chat changed, as it is now. Other files are not served. */
async function GET_handler(request: NextRequest, context: FilesOfChatParams) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const asked = await chatOfFiles(request, context);
  if ('refused' in asked) return asked.refused;
  const file = request.nextUrl.searchParams.get('path') ?? '';
  const isOfChat = file && (await askEarlierFiles('steps', { selection: asked, file })).length > 0;
  if (isOfChat) await assertInReach(asked, [file]);
  const found = isOfChat ? await stat(file).catch(() => undefined) : undefined;
  if (!found?.isFile()) return NextResponse.json(refusal('file-gone', 'File not found'), { status: 404 });
  const { mimeType, family } = classifyAttachment(file);
  return new NextResponse(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: {
      ...storedFileHeaders(family === 'text' ? `${mimeType}; charset=utf-8` : mimeType, path.basename(file)),
      'Content-Length': String(found.size),
      'Cache-Control': 'private, no-store',
    },
  });
}

export const GET = withWorkspaceRoute(GET_handler);
