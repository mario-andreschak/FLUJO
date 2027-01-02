'use client';

import ChatBubbleOutlineRounded from '@mui/icons-material/ChatBubbleOutlineRounded';
import { NEW_CHAT } from '@/frontend/chat/store';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useOpenChat } from '@/frontend/hooks/useOpenChat';
import { useChatOfView } from './useChatOfView';
import styles from './views.module.css';

/** In the head of a view that stands away from its chat: names the chat, and leads there. */
export function ChatOfView({ chatId }: { chatId: string }) {
  const { t } = useI18n();
  const openChat = useOpenChat();
  const chat = useChatOfView(chatId);
  if (chat === undefined) return null;
  return (
    <QuietButton
      size="small"
      className={styles.chat}
      aria-label={t('views.chat', { chat })}
      startIcon={<ChatBubbleOutlineRounded fontSize="small" />}
      onClick={() => openChat(chatId === NEW_CHAT ? undefined : chatId)}
    >
      <CutText>{chat}</CutText>
    </QuietButton>
  );
}
