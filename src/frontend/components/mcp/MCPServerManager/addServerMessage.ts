import type { AddServerResult } from '@/frontend/hooks/useServerStatus';
import type { Translator } from '@/frontend/i18n';

/** What to tell the user when adding a server was refused; it always names the server. */
export function addServerMessage(result: Extract<AddServerResult, { ok: false }>, name: string, t: Translator): string {
  if (result.nameTaken) return t('mcp.server.nameTaken', { name });
  const failed = t('mcp.server.addFailed', { name });
  return result.error ? `${failed} ${result.error}` : failed;
}
