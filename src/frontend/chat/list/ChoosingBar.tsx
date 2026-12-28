import { IconButton } from '@mui/material';
import ArchiveOutlined from '@mui/icons-material/ArchiveOutlined';
import CheckRounded from '@mui/icons-material/CheckRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import DoneAllRounded from '@mui/icons-material/DoneAllRounded';
import StarOutlineRounded from '@mui/icons-material/StarOutlineRounded';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../store/react';
import { actionsFor } from './rowActions';
import type { ListActions } from './useListActions';
import type { Choosing } from './useChoosing';
import type { ListFocus } from './useListFocus';
import styles from './ListHead.module.css';

/** What can be done with the chosen chats. It stands below the list, so that no row moves when choosing begins. */
export function ChoosingBar({ choosing, actions, focus }: {
  choosing: Choosing;
  actions: ListActions;
  focus: ListFocus['handlers'];
}) {
  const { t, tp } = useI18n();
  const ids = [...choosing.chosen];
  const can = actionsFor(useChatStore(state => ids.flatMap(id => state.rows.get(id) ?? [])));
  const { all } = choosing;
  const says = all && all.count === undefined ? t('chat.list.choosingAll')
    : tp(all?.count === ids.length ? 'chat.list.allChosen' : 'chat.list.chosen', ids.length);
  const button = (name: string, icon: React.ReactNode, act: () => void) => (
    <IconButton size="small" aria-label={name} title={name} onClick={act}>{icon}</IconButton>
  );

  return (
    <div className={styles.choosing} role="group" aria-label={tp('chat.list.chosen', ids.length)} {...focus}>
      <span role="status">{says}</span>
      {button(t('chat.list.chooseAll'), <DoneAllRounded />,
        () => void choosing.chooseAll(actions.everyChat))}
      {can.has('put-away') && button(t('chat.card.putAway'), <CheckRounded />, () => actions.putAway(ids))}
      {can.has('retry') && button(t('chat.talk.tryAgain'), <ActionIcon.Retry />, () => actions.retry(ids))}
      {can.has('restore') && button(t('chat.list.restore'), <ActionIcon.Reset />, () => actions.restore(ids))}
      {can.has('pin') && button(t('ui.list.star'), <StarOutlineRounded />, () => actions.pin(ids, true))}
      {can.has('unpin') && button(t('ui.list.unstar'), <StarOutlineRounded />, () => actions.pin(ids, false))}
      {can.has('archive') && button(t('chat.list.archive'), <ArchiveOutlined />, () => void actions.archive(ids))}
      {can.has('unarchive') && button(t('chat.list.unarchive'), <ActionIcon.Reopen />, () => actions.unarchive(ids))}
      {can.has('delete') && button(t(can.has('restore') ? 'trash.deleteForGood' : 'chat.list.delete'), <ActionIcon.Delete />, () => actions.delete(ids))}
      {button(t('chat.list.endChoosing'), <CloseRounded />, choosing.end)}
    </div>
  );
}
