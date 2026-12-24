import { useI18n } from '@/frontend/contexts/I18nContext';
import { findStartupFailureHint } from '@/utils/mcp/startupFailureHint';
import { addressOf, type AppConfig, type AppState } from './appFacts';

const NO_ANSWER = /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/;

/** Why an app does not start: in plain words when the cause is known, else in the words of the app. */
export function useWhyBroken() {
  const { t } = useI18n();
  return (app: AppConfig, { reason, output }: Extract<AppState, { kind: 'broken' }>): { text: string; isKnown: boolean } => {
    const known = findStartupFailureHint(output) ?? findStartupFailureHint(reason);
    if (known) return { text: t(`apps.broken.${known.kind}`, { target: known.target }), isKnown: true };
    const address = addressOf(app);
    if (address && reason && NO_ANSWER.test(reason)) return { text: t('apps.broken.noAnswer', { address }), isKnown: true };
    return { text: reason ?? t('apps.broken.noReason'), isKnown: false };
  };
}
