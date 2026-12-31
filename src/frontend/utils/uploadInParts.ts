import { v4 as uuidv4 } from 'uuid';

/** Well below what one request may carry; every part is one request. */
export const PART_BYTES = 16 * 1024 * 1024;
export const RETRY_AFTER_MS = [500, 2_000, 8_000];

export class UploadDiskFullError extends Error {
  constructor(readonly freeBytes: number) {
    super('The computer FLUJO runs on has too little free disk space.');
  }
}

export const pause = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });

/** While FLUJO cannot be reached at all the upload waits for it; an error it answers with counts as a try. */
async function sendPart(url: string, part: Blob, signal?: AbortSignal): Promise<number> {
  for (let attempt = 0, answers = 0; ; attempt++) {
    signal?.throwIfAborted();
    const response = await fetch(url, {
      method: 'PUT',
      signal,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: part,
    }).catch(() => undefined);
    const body = await response?.json().catch(() => undefined) as { received?: unknown; freeBytes?: unknown } | undefined;
    if (response?.status === 507) throw new UploadDiskFullError(Number(body?.freeBytes) || 0);
    if (response && (response.ok || response.status === 409) && typeof body?.received === 'number') return body.received;
    if (response && (response.status < 500 || answers++ >= RETRY_AFTER_MS.length)) throw new Error(`The upload was answered with ${response.status}`);
    await pause(RETRY_AFTER_MS[Math.min(attempt, RETRY_AFTER_MS.length - 1)]);
  }
}

/** A file the person took away again need not lie around. */
export function discardUpload(id: string): void {
  void fetch(`/api/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
}

interface UploadOptions {
  /** The id of an earlier try, which goes on where it stopped. A failed try stays there for the next one. */
  id?: string;
  signal?: AbortSignal;
  onProgress?: (received: number) => void;
}

/**
 * Sends a file of any size to FLUJO and returns the id other requests name it
 * by. A part that got lost on the way is sent again.
 */
export async function uploadInParts(file: Blob, query = '', { id: earlierId, signal, onProgress }: UploadOptions = {}): Promise<string> {
  const id = earlierId ?? uuidv4();
  let received = 0;
  try {
    do {
      const url = `/api/uploads/${encodeURIComponent(id)}?offset=${received}&size=${file.size}${query}`;
      received = await sendPart(url, file.slice(received, received + PART_BYTES), signal);
      onProgress?.(received);
    } while (received < file.size);
  } catch (error) {
    if (!earlierId) discardUpload(id);
    throw error;
  }
  return id;
}
