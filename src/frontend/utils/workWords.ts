import { changeTime } from '@/frontend/components/MachineChanges/changeWords';
import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { ChatRun } from '@/shared/types/chatPage';

export type Waits = Pick<ChatRun, 'retryAt' | 'waitsFor' | 'app' | 'automation'>;

/** What keeps the AI from going on, and when it goes on. `undefined` while it works. */
export function waitsWords({ retryAt, waitsFor, app, automation }: Waits, { t, formatDate }: Pick<I18nContextValue, 't' | 'formatDate'>): string | undefined {
  if (retryAt) return t('chat.talk.retry', { time: changeTime(retryAt, formatDate) });
  if (automation) return t('chat.talk.state.automationNamed', { name: automation });
  return waitsFor && t(`chat.talk.state.${waitsFor}`, { app: app ?? '' });
}
