import { useI18n } from '@/frontend/contexts/I18nContext';
import { NAMES_OF_APPS } from '@/shared/types/broughtChats';
import { useChatStore } from '../../store/react';
import { Quiet } from '../pieces';

/** Where a chat of another app is from, and the folder it worked in when that is gone. */
export function Origin({ chatId }: { chatId: string }) {
  const { t, formatDate } = useI18n();
  const origin = useChatStore(state => state.rows.get(chatId)?.broughtIn);
  if (!origin) return null;
  return (
    <>
      <Quiet>{t('bringIn.from', { app: NAMES_OF_APPS[origin.app], date: formatDate(origin.at, { dateStyle: 'long' }) })}</Quiet>
      {origin.goneFolder && <Quiet>{t('bringIn.goneFolder', { folder: origin.goneFolder })}</Quiet>}
    </>
  );
}
