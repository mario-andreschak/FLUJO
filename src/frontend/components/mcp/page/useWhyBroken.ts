import { awayWords } from '@/frontend/components/Fleet/problemWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { heldBackInWords } from '@/frontend/utils/heldBack';
import { toldReason } from '@/frontend/utils/request';
import { findStartupFailureHint } from '@/utils/mcp/startupFailureHint';
import { addressOf, isForOthersToStart, type AppConfig, type AppState } from './appFacts';

const KEY_REFUSED = 'apps.broken.keyRefused';

/** What the ways to reach an app say, the first match counts. */
const AT_AN_ADDRESS: readonly [RegExp, TranslationKey][] = [
  [/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/, 'apps.broken.noAnswer'],
  [/\b(?:HTTP|status(?: code)?:?) 5\d\d\b/i, 'apps.broken.addressFails'],
  [/authorization header|invalid[_ ]token|unauthori[sz]ed|forbidden|\b40[13]\b/i, KEY_REFUSED],
  [/Error POSTing to endpoint|NOT_IMPLEMENTED|ERA_NEGOTIATION|content[- ]type|not valid JSON|Unexpected token|SSE error|Unexpected server response/i, 'apps.broken.noApp'],
];

const TOO_SLOW = /timed out|timeout|-32001/i;
const CLOSED_AT_ONCE = /Connection closed|-32000/;

const sendsAnything = (app: AppConfig): boolean => 'headers' in app && Object.keys(app.headers ?? {}).length > 0;

/** Why an app does not start, in one sentence, and what the program or FLUJO wrote about it. */
export function useWhyBroken() {
  const { t, locale } = useI18n();
  const sentence = (app: AppConfig, { reason, output, errorCode, away }: Extract<AppState, { kind: 'broken' }>): string => {
    if (away) return awayWords(away, t, locale);
    const refusal = heldBackInWords(reason) ?? toldReason({ errorCode });
    if (refusal) return refusal;
    if (errorCode === 'stopped') return t('apps.broken.stopped');
    if (errorCode === 'sign_in_check') return t('apps.broken.signInCheck');
    const known = findStartupFailureHint(output) ?? findStartupFailureHint(reason);
    if (known) return t(`apps.broken.${known.kind}`, { target: known.target });
    if (!reason) return t('apps.broken.noReason');
    const address = addressOf(app);
    const atAddress = address && AT_AN_ADDRESS.find(([pattern]) => pattern.test(reason));
    if (atAddress) return t(atAddress[1] === KEY_REFUSED && !sendsAnything(app) ? 'apps.broken.keyWanted' : atAddress[1], { address });
    if (TOO_SLOW.test(reason)) return t('apps.broken.tooSlow');
    return t(!address && CLOSED_AT_ONCE.test(reason) ? 'apps.broken.endedAtOnce' : 'apps.broken.unknown');
  };
  return (app: AppConfig, state: Extract<AppState, { kind: 'broken' }>): { text: string; wrote: string } => ({
    text: sentence(app, state),
    wrote: [...new Set([state.output, state.errorCode === 'stopped' || state.away || isForOthersToStart(state) ? undefined : state.reason])].filter(Boolean).join('\n'),
  });
}
