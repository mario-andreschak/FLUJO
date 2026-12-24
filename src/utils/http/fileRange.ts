/** Where a download goes on: the first byte that is still missing, or 0 when the whole file is wanted. */
export function resumeAt(request: Request, { size, etag }: { size: number; etag: string }): number {
  const start = Number(/^bytes=(\d+)-$/.exec(request.headers.get('range')?.trim() ?? '')?.[1] ?? 0);
  const about = request.headers.get('if-range');
  return start < size && (!about || about === etag) ? start : 0;
}

/** The answer of a download that can be resumed. */
export function resumableResponse(content: ReadableStream<Uint8Array>, { size, etag, start }: { size: number; etag: string; start: number }, headers: Record<string, string>): Response {
  return new Response(content, {
    status: start ? 206 : 200,
    headers: {
      ...headers,
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Content-Length': String(size - start),
      ...(start ? { 'Content-Range': `bytes ${start}-${size - 1}/${size}` } : {}),
    },
  });
}
