import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../../store/react';

export function useBranchTitle(chatId: string): string {
  const { t } = useI18n();
  const title = useChatStore(state => state.rows.get(chatId)?.title);
  return t('chat.page.splitTitle', { title: title ?? t('chat.page.untitled') });
}
