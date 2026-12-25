import type { TranslationKey, Translator } from '@/frontend/i18n';
import { GLOBAL_VARIABLE_NOT_SENT } from '@/shared/types/mcp';
import { APP_NEEDS_RIGHT, appThatNeedsRight } from '@/shared/types/mcp/appUse';
import { waitingValueIn } from '@/shared/types/valuePlaces';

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

/** An answer that says why FLUJO held something back, in the reader's language; nothing for any other answer. */
export function refusalInWords(answer: string, t: Translator): string | undefined {
  if (appThatNeedsRight(answer) !== undefined) return t('mcp.refused.needsRight');
  const waiting = waitingValueIn(answer);
  return waiting && t('values.place.waits', waiting);
}

/** Why FLUJO did not send a request to an app, in the reader's language; nothing for any other failure. */
export function mcpRefusalText({ errorCode, error }: { errorCode?: string; error?: string }, t: Translator): string | undefined {
  const key = errorCode && REFUSALS.get(errorCode);
  return key ? t(key) : refusalInWords(error ?? '', t);
}
