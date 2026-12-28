import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readRunResourceRange } from '@/backend/services/runResources';
import { buildRunResourceUri, parseRunResourceUri } from '@/backend/services/runResources/address';
import { runResourceUriInChat } from '@/backend/services/runResources/inChat';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { storedFileHeaders } from '@/shared/contentDisposition';

/**
 * Browser-facing payload endpoint for persisted model/tool media.
 *
 * The run-resource index remains the source of truth; this route hands out its
 * bytes page by page so <img>, <audio>, and <video> can consume a file of any
 * size without putting base64 in conversation JSON. A chat that is a copy asks
 * for its own file; `from` names the chat it is in when the copy has none.
 */
const PAGE_BYTES = 4 * 1024 * 1024;

function restOfFile(uri: string, first: Buffer, total: number): ReadableStream<Uint8Array> {
  let sent = 0;
  let next: Buffer | undefined = first;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const data = next ?? (await readRunResourceRange(uri, sent, sent + PAGE_BYTES - 1))?.data;
      next = undefined;
      if (!data?.byteLength && sent < total) return controller.error(new Error('The file is not here any more.'));
      if (data?.byteLength) controller.enqueue(Uint8Array.from(data));
      sent += data?.byteLength ?? 0;
      if (sent >= total) controller.close();
    },
  });
}

async function GET_handler(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{ conversationId: string; resourceId: string }>;
  },
) {
  const lock = await assertUnlocked({ openai: true, toRead: true });
  if (lock) return lock;

  const { conversationId, resourceId } = await params;
  if (!conversationId || !resourceId) {
    return NextResponse.json({ error: 'Missing resource identifier' }, { status: 400 });
  }
  const from = request.nextUrl.searchParams.get('from') ?? conversationId;
  const uri = await runResourceUriInChat(buildRunResourceUri(from, resourceId), conversationId);

  const state = await loadConversationState(parseRunResourceUri(uri)?.conversationId ?? conversationId);
  if (!state || isPersonaOwnedConversationState(state)) {
    const notLocal = assertLocalRequest(request);
    if (notLocal) return notLocal;
  }

  try {
    const access = {
      at: Date.now(),
      source: 'res-ref' as const,
    };
    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        return new NextResponse(null, { status: 416 });
      }
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : start + PAGE_BYTES - 1;
      const ranged = await readRunResourceRange(uri, start, end, access);
      if (!ranged) {
        return NextResponse.json({ error: 'Resource not found' }, { status: 404 });
      }
      if (ranged.start >= ranged.total) {
        return new NextResponse(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${ranged.total}` },
        });
      }
      return new NextResponse(Uint8Array.from(ranged.data), {
        status: 206,
        headers: {
          ...storedFileHeaders(ranged.entry.mimeType, ranged.entry.name ?? ranged.entry.id),
          'Content-Length': String(ranged.data.byteLength),
          'Content-Range': `bytes ${ranged.start}-${ranged.end}/${ranged.total}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=31536000, immutable',
        },
      });
    }

    const read = await readRunResourceRange(uri, 0, PAGE_BYTES - 1, access);
    if (!read) {
      return NextResponse.json({ error: 'Resource not found' }, { status: 404 });
    }
    return new NextResponse(restOfFile(uri, read.data, read.total), {
      headers: {
        ...storedFileHeaders(read.entry.mimeType, read.entry.name ?? read.entry.id),
        'Content-Length': String(read.total),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Unsafe run-resource')) {
      return NextResponse.json({ error: 'Invalid resource identifier' }, { status: 400 });
    }
    return NextResponse.json({ error: 'Failed to read resource' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
