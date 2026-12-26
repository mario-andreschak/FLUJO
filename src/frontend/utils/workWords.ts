import { fleetErrorWords, machineOfError } from '@/frontend/components/Chat/fleetTexts';
import { isAway } from '@/frontend/components/Fleet/problemWords';
import { changeTime } from '@/frontend/components/MachineChanges/changeWords';
import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { ChatRun } from '@/shared/types/chatPage';

export type Waits = Pick<ChatRun, 'retryAt' | 'there' | 'waitsFor' | 'app' | 'automation'>;

/** What keeps the AI from going on, and when it goes on. `undefined` while it works. */
export function waitsWords({ retryAt, there, waitsFor, app, automation }: Waits, { t, formatDate, locale }: Pick<I18nContextValue, 't' | 'formatDate' | 'locale'>): string | undefined {
  if (retryAt) {
    const goesOn = isAway(machineOfError(there)?.code) ? t('chat.talk.goesOnWhenBack') : t('chat.talk.retry', { time: changeTime(retryAt, formatDate) });
    return [fleetErrorWords(there, t, locale)?.message, goesOn].filter(Boolean).join(' ');
  }
  if (automation) return t('chat.talk.state.automationNamed', { name: automation });
  return waitsFor && t(`chat.talk.state.${waitsFor}`, { app: app ?? '' });
}
