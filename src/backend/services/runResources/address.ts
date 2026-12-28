import { RUN_RESOURCE_SCHEME } from '@/shared/types/runResources';

// Ids and conversation ids become file/directory names, so they must pass the
// same gate as storage collection ids — anything else could escape the store
// directory (path traversal). URIs are PARSED into these ids and re-validated;
// they are never joined into paths directly (Windows-safe: only uuid-shaped
// names ever reach the filesystem).
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function buildRunResourceUri(conversationId: string, id: string): string {
  return `${RUN_RESOURCE_SCHEME}${conversationId}/${id}`;
}

/**
 * Parse a flujo://run/<conversationId>/<id> URI. Returns null for anything
 * else (including URIs whose segments would be unsafe as file names).
 */
export function parseRunResourceUri(uri: string): { conversationId: string; id: string } | null {
  if (typeof uri !== 'string' || !uri.startsWith(RUN_RESOURCE_SCHEME)) return null;
  const rest = uri.slice(RUN_RESOURCE_SCHEME.length);
  const parts = rest.split('/');
  if (parts.length !== 2) return null;
  const [conversationId, id] = parts;
  if (!SAFE_ID.test(conversationId) || !SAFE_ID.test(id)) return null;
  return { conversationId, id };
}
