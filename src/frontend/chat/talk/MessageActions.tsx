"use client";

import { useState } from 'react';
import {
  IconButton,
  Menu,
  MenuItem,
  ListItemText,
  Tooltip,
} from '@mui/material';
import CallSplitRoundedIcon from '@mui/icons-material/CallSplitRounded';
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded';
import RestoreRoundedIcon from '@mui/icons-material/RestoreRounded';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessageAction, MessageActionRequest } from './types';
import styles from './ReadingColumn.module.css';

export function MessageActions({
  message,
  canEdit,
  onAction,
}: {
  message: FlujoChatMessage;
  canEdit: boolean;
  onAction?: (request: MessageActionRequest) => void;
}) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const run = (action: MessageAction) => {
    onAction?.({ action, message });
    setMenu(null);
  };

  return (
    <div
      className={styles.messageActions}
      role="group"
      aria-label={t('chat.talk.actions')}
    >
      <Tooltip title={t('chat.talk.copy')}>
        <IconButton size="small" aria-label={t('chat.talk.copy')} onClick={() => run('copy')}>
          <ActionIcon.Copy fontSize="small" />
        </IconButton>
      </Tooltip>
      {canEdit && (
        <Tooltip title={t('chat.talk.edit')}>
          <IconButton size="small" aria-label={t('chat.talk.edit')} onClick={() => run('edit')}>
            <ActionIcon.Edit fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
      <Tooltip title={t('chat.talk.goBack')}>
        <IconButton size="small" aria-label={t('chat.talk.goBack')} onClick={() => run('go-back')}>
          <RestoreRoundedIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Tooltip title={t('chat.talk.branch')}>
        <IconButton size="small" aria-label={t('chat.talk.branch')} onClick={() => run('branch')}>
          <CallSplitRoundedIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Tooltip title={t('chat.talk.more')}>
        <IconButton
          size="small"
          aria-label={t('chat.talk.more')}
          onClick={event => setMenu(event.currentTarget)}
        >
          <MoreHorizRoundedIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
        <MenuItem onClick={() => run('leave-out')}>
          <ListItemText>{t('chat.talk.leaveOut')}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => run('copy-link')}>
          <ListItemText>{t('chat.talk.copyLink')}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => run('open-request')}>
          <ListItemText>{t('chat.talk.openRequest')}</ListItemText>
        </MenuItem>
      </Menu>
    </div>
  );
}
