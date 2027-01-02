import compact from 'lodash/compact';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { tokensIn } from '@/shared/utils/talkTurns';

/** What is said about a text to somebody who wants to see everything: who wrote it, when, and with how many tokens. */
export function useWriterWords() {
  const { t, formatNumber } = useI18n();
  return (message: FlujoChatMessage, name: string | undefined, time: string): string => {
    const tokens = tokensIn(message);
    return compact([name, time, tokens > 0 && t('chat.details.cost.tokens', { count: formatNumber(tokens) })]).join(' · ');
  };
}
