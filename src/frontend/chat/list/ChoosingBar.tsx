import { IconButton } from '@mui/material';
import ArchiveOutlined from '@mui/icons-material/ArchiveOutlined';
import CloseRounded from '@mui/icons-material/CloseRounded';
import DoneAllRounded from '@mui/icons-material/DoneAllRounded';
import PushPinOutlined from '@mui/icons-material/PushPinOutlined';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ListActions } from './useListActions';
import type { Choosing } from './useChoosing';
import styles from './ListHead.module.css';

/** What can be done with the chosen chats. It stands below the list, so that no row moves when choosing begins. */
export function ChoosingBar({ choosing, actions, isTrash }: {
  choosing: Choosing;
  actions: ListActions;
  isTrash: boolean;
}) {
  const { t, tp } = useI18n();
  const ids = [...choosing.chosen];
  const button = (name: string, icon: React.ReactNode, act: () => void) => (
    <IconButton size="small" aria-label={name} title={name} onClick={act}>{icon}</IconButton>
  );

  return (
    <div className={styles.choosing} role="group" aria-label={tp('chat.list.chosen', ids.length)}>
      <span role="status">{tp('chat.list.chosen', ids.length)}</span>
      {button(t('chat.list.chooseAll'), <DoneAllRounded />,
        () => void actions.everyChat().then(choosing.chooseAll))}
      {ids.length > 0 && isTrash && button(t('chat.list.restore'), <ActionIcon.Reset />, () => actions.restore(ids))}
      {ids.length > 0 && !isTrash && (
        <>
          {button(t('chat.list.pin'), <PushPinOutlined />, () => actions.pin(ids, true))}
          {button(t('chat.list.archive'), <ArchiveOutlined />, () => actions.archive(ids))}
          {button(t('chat.list.delete'), <ActionIcon.Delete />, () => actions.delete(ids))}
        </>
      )}
      {button(t('chat.list.endChoosing'), <CloseRounded />, choosing.end)}
    </div>
  );
}
