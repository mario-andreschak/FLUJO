import { useId, useState, type ReactNode } from 'react';
import {
  Divider,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Typography,
  useMediaQuery,
  type MenuProps,
} from '@mui/material';
import ArchiveOutlined from '@mui/icons-material/ArchiveOutlined';
import CheckRounded from '@mui/icons-material/CheckRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import PushPinOutlined from '@mui/icons-material/PushPinOutlined';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { isAutomationRow, type ConversationListItem } from '@/shared/types/chatPage';
import { AUTOMATION_TELLS } from '@/shared/types/plannedExecution';
import { actionsFor, type RowAction } from './rowActions';
import type { ListActions } from './useListActions';

const COPIED_IS_SEEN_MS = 900;

export interface RowMenuPlace {
  /** The row it was opened at. */
  id: string;
  /** The chats of a row that stands for several, and what it is called. */
  runs?: readonly string[];
  name?: string;
  anchor: Element | { left: number; top: number };
}

export interface RowMenuProps {
  place: RowMenuPlace;
  /** What the actions are for: this chat, or all chosen ones when it is one of them. */
  rows: readonly ConversationListItem[];
  actions: ListActions;
  onRename: (id: string) => void;
  onClose: () => void;
  /** What else can be done with a chat where the menu is. */
  before?: readonly MenuEntry[];
}

export interface MenuEntry {
  key: string;
  name: string;
  icon: ReactNode;
  act: () => void;
  staysOpen?: boolean;
}

export function RowMenu({ place, rows, actions, onRename, onClose, before = [] }: RowMenuProps) {
  const { t } = useI18n();
  const tellId = useId();
  const isTouched = useMediaQuery('(pointer: coarse)', { noSsr: true });
  const [copied, setCopied] = useState(false);
  useTimeout(onClose, copied ? COPIED_IS_SEEN_MS : null);

  const ids = rows.map(row => row.id);
  const single = rows.length === 1 ? rows[0] : undefined;
  const name = place.name ?? single?.title;
  const can = actionsFor(rows);

  const all: Array<MenuEntry & { key: RowAction }> = [
    { key: 'put-away', name: t('chat.card.putAway'), icon: <CheckRounded />, act: () => actions.putAway(ids) },
    { key: 'retry', name: t('chat.talk.tryAgain'), icon: <ActionIcon.Retry />, act: () => actions.retry(ids) },
    { key: 'restore', name: t('chat.list.restore'), icon: <ActionIcon.Reset />, act: () => actions.restore(ids) },
    { key: 'rename', name: t('chat.list.rename'), icon: <ActionIcon.Edit />, act: () => onRename(ids[0]) },
    { key: 'pin', name: t('chat.list.pin'), icon: <PushPinOutlined />, act: () => actions.pin(ids, true) },
    { key: 'unpin', name: t('chat.list.unpin'), icon: <PushPinOutlined />, act: () => actions.pin(ids, false) },
    { key: 'archive', name: t('chat.list.archive'), icon: <ArchiveOutlined />, act: () => void actions.archive(ids) },
    { key: 'unarchive', name: t('chat.list.unarchive'), icon: <ActionIcon.Reopen />, act: () => actions.unarchive(ids) },
    { key: 'stop', name: t('chat.list.stop'), icon: <ActionIcon.Stop />, act: () => actions.stop(ids[0]) },
    { key: 'duplicate', name: t('chat.list.duplicate'), icon: <ActionIcon.Copy />, act: () => void actions.duplicate(ids[0]) },
  ];
  const tells = single?.automation && isAutomationRow(single) && can.has('delete') && !can.has('restore') ? single.automation.tell : undefined;
  const link: MenuEntry | undefined = single && !can.has('restore') ? {
    key: 'link',
    name: t(copied ? 'chat.list.linkCopied' : 'chat.list.copyLink'),
    icon: copied ? <CheckRounded /> : <LinkRounded />,
    act: () => void actions.copyLink(single.id).then(setCopied),
    staysOpen: true,
  } : undefined;

  const position: Partial<MenuProps> = place.anchor instanceof Element
    ? { anchorEl: place.anchor }
    : { anchorReference: 'anchorPosition', anchorPosition: place.anchor };
  const item = ({ key, name, icon, act, staysOpen }: MenuEntry) => (
    <MenuItem
      key={key}
      onClick={() => {
        if (!staysOpen) onClose();
        act();
      }}
    >
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText aria-live={staysOpen ? 'polite' : undefined}>{name}</ListItemText>
    </MenuItem>
  );

  return (
    <Menu
      open
      onClose={onClose}
      onContextMenu={event => {
        event.preventDefault();
        onClose();
      }}
      slotProps={{ list: { dense: true, 'aria-label': name }, paper: { sx: { maxWidth: 'min(320px, 100%)' } } }}
      {...position}
    >
      {name && isTouched && (
        <Typography component="li" role="presentation" sx={{ px: 2, py: 0.75, fontWeight: 600, overflowWrap: 'anywhere' }}>
          {name}
        </Typography>
      )}
      {before.map(item)}
      {before.length > 0 && <Divider />}
      {all.filter(({ key }) => can.has(key)).map(item)}
      {link && item(link)}
      {tells && <Divider />}
      {tells && (
        <Typography component="li" role="presentation" variant="body2" color="textSecondary" id={tellId} sx={{ px: 2, py: 0.5 }}>
          {t('automations.tell.title')}
        </Typography>
      )}
      {tells && AUTOMATION_TELLS.map(tell => (
        <MenuItem
          key={tell}
          role="menuitemradio"
          aria-checked={tell === tells}
          aria-describedby={tellId}
          onClick={() => {
            onClose();
            void actions.tell(ids[0], tell);
          }}
        >
          <ListItemIcon>{tell === tells && <CheckRounded />}</ListItemIcon>
          <ListItemText>{t(`automations.tell.${tell}`)}</ListItemText>
        </MenuItem>
      ))}
      {can.has('delete') && <Divider />}
      {can.has('delete') && item({
        key: 'delete', name: t(can.has('restore') ? 'trash.deleteForGood' : 'chat.list.delete'), icon: <ActionIcon.Delete />, act: () => actions.delete(ids),
      })}
    </Menu>
  );
}
