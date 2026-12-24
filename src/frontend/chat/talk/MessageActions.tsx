'use client';

import { useState } from 'react';
import { IconButton, Menu, MenuItem, Tooltip } from '@mui/material';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { useTalk } from './talkContext';
import type { MessageAction } from './types';
import styles from './ReadingColumn.module.css';

const names = {
  copy: 'chat.talk.copy',
  edit: 'chat.talk.edit',
  'go-back': 'chat.talk.goBack',
  branch: 'chat.talk.branch',
  'leave-out': 'chat.talk.leaveOut',
  'take-in': 'chat.talk.takeIn',
  'copy-link': 'chat.talk.copyLink',
  'open-request': 'chat.talk.openRequest',
} as const satisfies Partial<Record<MessageAction, string>>;

const icons = {
  copy: ActionIcon.Copy,
  edit: ActionIcon.Edit,
  'go-back': ActionIcon.GoBack,
  branch: ActionIcon.Branch,
};

export function MessageActions({ message, isMine }: { message: FlujoChatMessage; isMine: boolean }) {
  const { t } = useI18n();
  const { onAction } = useTalk();
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const inMenu: Array<keyof typeof names> = [
    message.disabled ? 'take-in' : 'leave-out', 'copy-link', ...(isMine ? [] : ['open-request' as const]),
  ];
  return (
    <div className={styles.actions} role="group" aria-label={t('chat.talk.actions')}>
      {(Object.keys(icons) as Array<keyof typeof icons>).filter(action => isMine || action !== 'edit').map(action => {
        const Icon = icons[action];
        return (
          <Tooltip key={action} title={t(names[action])}>
            <IconButton aria-label={t(names[action])} onClick={() => onAction(action, message.id)}>
              <Icon />
            </IconButton>
          </Tooltip>
        );
      })}
      <Tooltip title={t('chat.talk.more')}>
        <IconButton
          aria-label={t('chat.talk.more')}
          aria-haspopup="menu"
          aria-expanded={menuAt !== null}
          onClick={event => setMenuAt(event.currentTarget)}
        >
          <MoreHorizRounded />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={menuAt} open={menuAt !== null} onClose={() => setMenuAt(null)}>
        {inMenu.map(action => (
          <MenuItem
            key={action}
            onClick={() => {
              setMenuAt(null);
              onAction(action, message.id);
            }}
          >
            {t(names[action])}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}
