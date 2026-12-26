import { useI18n } from '@/frontend/contexts/I18nContext';
import { whatHappensToWork } from './NewVersionLine';
import { useVersionNews } from './useVersionNews';

/** What a new start does to the chats at work, for a question that leads to one. */
export function useWorkWords(isStarting: boolean): string {
  const words = useI18n();
  const { value: news } = useVersionNews().reading;
  return isStarting && news?.canStartAgain ? whatHappensToWork(news, words) : '';
}
