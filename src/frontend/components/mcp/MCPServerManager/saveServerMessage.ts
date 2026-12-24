import type { SaveServerResult } from '@/frontend/hooks/useServerStatus';
import type { Translator } from '@/frontend/i18n';

type Refused = Extract<SaveServerResult, { ok: false }>;

function saveMessage(failed: 'mcp.server.addFailed' | 'mcp.server.updateFailed', result: Refused, name: string, t: Translator): string {
  if (result.nameTaken) return t('mcp.server.nameTaken', { name });
  if (result.hostAccessRequired) return t('mcp.server.hostAccessNeeded', { name });
  return result.error ? `${t(failed, { name })} ${result.error}` : t(failed, { name });
}

/** What to tell the user when adding a server was refused; it always names the server. */
export const addServerMessage = (result: Refused, name: string, t: Translator) => saveMessage('mcp.server.addFailed', result, name, t);

/** What to tell the user when a change to a server was refused; it always names the server. */
export const updateServerMessage = (result: Refused, name: string, t: Translator) => saveMessage('mcp.server.updateFailed', result, name, t);
