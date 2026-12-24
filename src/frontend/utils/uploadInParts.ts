import { v4 as uuidv4 } from 'uuid';

/** Well below what one request may carry; every part is one request. */
const PART_BYTES = 16 * 1024 * 1024;
const RETRY_AFTER_MS = [500, 2_000, 8_000];

export class UploadDiskFullError extends Error {
  constructor(readonly freeBytes: number) {
    super('The computer FLUJO runs on has too little free disk space.');
  }
}

const pause = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });

async function sendPart(url: string, part: Blob): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: part,
    }).catch((error: unknown) => {
      if (attempt >= RETRY_AFTER_MS.length) throw error;
      return undefined;
    });
    const body = await response?.json().catch(() => undefined) as { received?: unknown; freeBytes?: unknown } | undefined;
    if (response?.status === 507) throw new UploadDiskFullError(Number(body?.freeBytes) || 0);
    if (response && (response.ok || response.status === 409) && typeof body?.received === 'number') return body.received;
    if (response && (response.status < 500 || attempt >= RETRY_AFTER_MS.length)) throw new Error(`The upload was answered with ${response.status}`);
    await pause(RETRY_AFTER_MS[attempt]);
  }
}

/** A file the person took away again need not lie around. */
export function discardUpload(id: string): void {
  void fetch(`/api/uploads/${id}`, { method: 'DELETE' }).catch(() => undefined);
}

/**
 * Sends a file of any size to FLUJO and returns the id other requests name it
 * by. A part that got lost on the way is sent again.
 */
export async function uploadInParts(file: Blob, query = ''): Promise<string> {
  const id = uuidv4();
  let received = 0;
  do {
    const url = `/api/uploads/${id}?offset=${received}&size=${file.size}${query}`;
    received = await sendPart(url, file.slice(received, received + PART_BYTES));
  } while (received < file.size);
  return id;
}
