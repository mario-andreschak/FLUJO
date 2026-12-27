import { useId, useState } from 'react';
import {
  Divider,
  Menu,
  MenuItem,
  Typography,
  useMediaQuery,
  type MenuProps,
} from '@mui/material';
import { inMoreMenuOrder } from '@/frontend/components/ui';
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
    { key: 'put-away', name: t('chat.card.putAway'), act: () => actions.putAway(ids) },
    { key: 'retry', name: t('chat.talk.tryAgain'), act: () => actions.retry(ids) },
    { key: 'restore', name: t('chat.list.restore'), act: () => actions.restore(ids) },
    { key: 'rename', name: t('chat.list.rename'), act: () => onRename(ids[0]) },
    { key: 'pin', name: t('ui.list.star'), act: () => actions.pin(ids, true) },
    { key: 'unpin', name: t('ui.list.unstar'), act: () => actions.pin(ids, false) },
    { key: 'archive', name: t('chat.list.archive'), act: () => void actions.archive(ids) },
    { key: 'unarchive', name: t('chat.list.unarchive'), act: () => actions.unarchive(ids) },
    { key: 'stop', name: t('chat.list.stop'), act: () => actions.stop(ids[0]) },
    { key: 'duplicate', name: t('ui.list.duplicate'), act: () => void actions.duplicate(ids[0]) },
  ];
  const tells = single?.automation && isAutomationRow(single) && can.has('delete') && !can.has('restore') ? single.automation.tell : undefined;
  const link: MenuEntry | undefined = single && !can.has('restore') ? {
    key: 'link',
    name: t(copied ? 'chat.list.linkCopied' : 'chat.list.copyLink'),
    act: () => void actions.copyLink(single.id).then(setCopied),
    staysOpen: true,
  } : undefined;

  const position: Partial<MenuProps> = place.anchor instanceof Element
    ? { anchorEl: place.anchor }
    : { anchorReference: 'anchorPosition', anchorPosition: place.anchor };
  const item = ({ key, name, act, staysOpen }: MenuEntry) => (
    <MenuItem
      key={key}
      onClick={() => {
        if (!staysOpen) onClose();
        act();
      }}
    >
      <span aria-live={staysOpen ? 'polite' : undefined}>{name}</span>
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
      {inMoreMenuOrder(all.filter(({ key }) => can.has(key))).map(item)}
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
          {t(`automations.tell.${tell}`)}
        </MenuItem>
      ))}
      {can.has('delete') && <Divider />}
      {can.has('delete') && item({
        key: 'delete', name: t(can.has('restore') ? 'trash.deleteForGood' : 'chat.list.delete'), act: () => actions.delete(ids),
      })}
    </Menu>
  );
}
