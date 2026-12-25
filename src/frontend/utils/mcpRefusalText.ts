import type { TranslationKey, Translator } from '@/frontend/i18n';
import { GLOBAL_VARIABLE_NOT_SENT } from '@/shared/types/mcp';
import { APP_NEEDS_RIGHT } from '@/shared/types/mcp/appUse';

const REFUSALS = new Map<string, TranslationKey>([
  [GLOBAL_VARIABLE_NOT_SENT, 'mcp.refused.globalVariable'],
  [APP_NEEDS_RIGHT, 'mcp.refused.needsRight'],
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
