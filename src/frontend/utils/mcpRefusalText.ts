import type { TranslationKey, Translator } from '@/frontend/i18n';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accountRules';
import { GLOBAL_VARIABLE_NOT_SENT } from '@/shared/types/mcp';

const REFUSALS = new Map<string, TranslationKey>([
  [HOST_ACCESS_REQUIRED, 'people.app.host'],
  [GLOBAL_VARIABLE_NOT_SENT, 'mcp.refused.globalVariable'],
  ['ISOLATION_UNAVAILABLE', 'mcp.refused.isolationUnavailable'],
  ['ISOLATION_POLICY_INVALID', 'mcp.refused.reviewSettings'],
  ['HOST_POLICY_INVALID', 'mcp.refused.reviewSettings'],
  ['ISOLATION_RECONSENT_REQUIRED', 'mcp.refused.renewApproval'],
  ['HOST_CONSENT_REQUIRED', 'mcp.refused.renewApproval'],
  ['HOST_SOURCE_CHANGED', 'mcp.refused.renewApproval'],
]);

/** Why FLUJO did not send a request to a protected app, in the reader's language; nothing for any other failure. */
export function mcpRefusalText({ errorCode }: { errorCode?: string }, t: Translator): string | undefined {
  const key = errorCode && REFUSALS.get(errorCode);
  return key ? t(key) : undefined;
}
