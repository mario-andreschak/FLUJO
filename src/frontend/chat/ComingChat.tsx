import Spinner from '@/frontend/components/shared/Spinner';
import { CutText, MenuButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import { useChatStore } from './store/react';
import page from './ChatPage.module.css';
import start from './Start.module.css';

/** Start or a chat while the page of the chats is still on its way. */
export function ComingChat({ chatId }: { chatId: string | undefined }) {
  const { t } = useI18n();
  const row = useChatStore(({ rows }) => chatId === undefined ? undefined : rows.get(chatId));
  if (chatId === undefined) {
    return (
      <div className={page.page}>
        <div className={page.chat} data-new>
          <header className={page.headOfStart}><MenuButton /></header>
          <h1 className={start.title}>{t('chat.start.title')}</h1>
          <div className={start.coming}><Spinner /></div>
        </div>
      </div>
    );
  }
  return (
    <div className={page.page}>
      <div className={page.chat}>
        <header className={page.head}>
          <MenuButton />
          {row && <h1 className={page.title}><CutText variant="h3">{nameOfRow(row, t)}</CutText></h1>}
        </header>
        <div className={start.coming}><Spinner /></div>
      </div>
    </div>
  );
}
