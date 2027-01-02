import { timeWords, useStartOfToday } from '@/frontend/chat/store/timeWords';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** "14:05" today, "yesterday, 14:05", and the day for everything further away. */
export function useNearTime(): (time: number) => string {
  const i18n = useI18n();
  const today = useStartOfToday();
  return (time) => timeWords(time, today, i18n);
}
