import { useState } from 'react';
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
import { chatStateOf, type ConversationListItem } from '@/shared/types/chatPage';
import type { ListActions } from './useListActions';

const COPIED_IS_SEEN_MS = 900;

export interface RowMenuPlace {
  /** The chat it was opened at. */
  id: string;
  anchor: Element | { left: number; top: number };
  /** Set at the chat of a helper. */
  helper?: ConversationListItem;
}

export interface RowMenuProps {
  place: RowMenuPlace;
  /** What the actions are for: this chat, or all chosen ones when it is one of them. */
  rows: readonly ConversationListItem[];
  actions: ListActions;
  onRename: (id: string) => void;
  onClose: () => void;
}

interface Entry {
  key: string;
  name: string;
  icon: React.ReactNode;
  act: () => void;
  staysOpen?: boolean;
}

export function RowMenu({ place, rows, actions, onRename, onClose }: RowMenuProps) {
  const { t } = useI18n();
  const isTouched = useMediaQuery('(pointer: coarse)', { noSsr: true });
  const [copied, setCopied] = useState(false);
  useTimeout(onClose, copied ? COPIED_IS_SEEN_MS : null);

  const isHelper = place.helper !== undefined;
  const ids = rows.map(row => row.id);
  const single = rows.length === 1 ? rows[0] : undefined;
  const isDeleted = rows.some(row => row.deletedAt !== undefined);
  const isPinned = rows.every(row => row.pinned);
  const isArchived = rows.every(row => row.archivedAt !== undefined);
  const works = single && ['working', 'needs-you', 'paused'].includes(chatStateOf(single));

  const entries: Entry[] = isDeleted ? [
    { key: 'restore', name: t('chat.list.restore'), icon: <ActionIcon.Reset />, act: () => actions.restore(ids) },
  ] : [
    ...(single && !isHelper ? [
      { key: 'rename', name: t('chat.list.rename'), icon: <ActionIcon.Edit />, act: () => onRename(single.id) },
    ] : []),
    ...(isHelper ? [] : [
      {
        key: 'pin',
        name: t(isPinned ? 'chat.list.unpin' : 'chat.list.pin'),
        icon: <PushPinOutlined />,
        act: () => actions.pin(ids, !isPinned),
      },
      isArchived
        ? { key: 'archive', name: t('chat.list.unarchive'), icon: <ActionIcon.Reopen />, act: () => actions.unarchive(ids) }
        : { key: 'archive', name: t('chat.list.archive'), icon: <ArchiveOutlined />, act: () => actions.archive(ids) },
    ]),
    ...(single && works ? [
      { key: 'stop', name: t('chat.list.stop'), icon: <ActionIcon.Stop />, act: () => actions.stop(single.id) },
    ] : []),
    ...(single && !isHelper ? [
      { key: 'duplicate', name: t('chat.list.duplicate'), icon: <ActionIcon.Copy />, act: () => void actions.duplicate(single.id) },
    ] : []),
    ...(single ? [{
      key: 'link',
      name: t(copied ? 'chat.list.linkCopied' : 'chat.list.copyLink'),
      icon: copied ? <CheckRounded /> : <LinkRounded />,
      act: () => void actions.copyLink(single.id).then(setCopied),
      staysOpen: true,
    }] : []),
  ];

  const position: Partial<MenuProps> = place.anchor instanceof Element
    ? { anchorEl: place.anchor }
    : { anchorReference: 'anchorPosition', anchorPosition: place.anchor };
  const item = ({ key, name, icon, act, staysOpen }: Entry) => (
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
      slotProps={{ list: { dense: true, 'aria-label': single?.title }, paper: { sx: { maxWidth: 'min(320px, 100%)' } } }}
      {...position}
    >
      {single && isTouched && (
        <Typography component="li" role="presentation" sx={{ px: 2, py: 0.75, fontWeight: 600, overflowWrap: 'anywhere' }}>
          {single.title}
        </Typography>
      )}
      {entries.map(item)}
      {!isDeleted && !isHelper && <Divider />}
      {!isDeleted && !isHelper && item({
        key: 'delete', name: t('chat.list.delete'), icon: <ActionIcon.Delete />, act: () => actions.delete(ids),
      })}
    </Menu>
  );
}
