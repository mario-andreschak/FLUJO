/** Browsers let go of 64 KB when a page goes away, counted over all its requests, some with their headers. */
const MOST_KEPT_BYTES = 48 * 1024;
let keptBytes = 0;

/** A change also reaches the server when the person reloads or closes the page right after it. */
export async function fetchAndKeep(url: string, options: RequestInit & { body?: string }): Promise<Response> {
  const bytes = new Blob([options.body ?? '']).size;
  if (options.method === 'GET' || keptBytes + bytes > MOST_KEPT_BYTES) return fetch(url, options);
  keptBytes += bytes;
  try {
    return await fetch(url, { ...options, keepalive: true });
  } finally {
    keptBytes -= bytes;
  }
}
