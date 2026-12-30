'use client';

import { IconButton, Menu, MenuItem, Tooltip } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import CheckRounded from '@mui/icons-material/CheckRounded';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import SwapHorizRounded from '@mui/icons-material/SwapHorizRounded';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { useTalk } from './talkContext';
import { canReadAloud } from './places/useReadAloud';
import type { MessageAction } from './types';
import styles from './ReadingColumn.module.css';

const names = {
  copy: 'chat.talk.copy',
  edit: 'chat.talk.edit',
  again: 'chat.talk.again',
  'again-with': 'chat.talk.againWith',
  'go-back': 'chat.talk.goBack',
  branch: 'chat.talk.branch',
  'leave-out': 'chat.talk.leaveOut',
  'take-in': 'chat.talk.takeIn',
  'copy-link': 'chat.talk.copyLink',
  'read-aloud': 'chat.talk.readAloud',
  'stop-reading': 'chat.talk.stopReading',
  compare: 'chat.talk.compare',
  'open-request': 'chat.talk.openRequest',
} as const satisfies Partial<Record<MessageAction, string>>;

const icons = {
  copy: ActionIcon.Copy,
  edit: ActionIcon.Edit,
  again: ActionIcon.Refresh,
  'again-with': SwapHorizRounded,
  'go-back': ActionIcon.GoBack,
  branch: ActionIcon.Branch,
};

const isAgain = (action: MessageAction) => action === 'again' || action === 'again-with';

interface MessageActionsProps {
  message: FlujoChatMessage;
  isMine: boolean;
  /** The own message it is the answer to. */
  asked?: string;
  /** The button the menu hangs on while it is open. */
  menuAt: HTMLElement | null;
  onMenu: (button: HTMLElement | null) => void;
}

export function messageMenuActions({
  message,
  isMine,
  readAloud,
  onlyForward,
  meeting,
}: {
  message: FlujoChatMessage;
  isMine: boolean;
  readAloud?: string;
  onlyForward?: boolean;
  meeting?: unknown;
}): Array<keyof typeof names> {
  return [
    ...(isMine || meeting ? [] : ['compare' as const]),
    ...(canReadAloud() ? [readAloud === message.id ? 'stop-reading' as const : 'read-aloud' as const] : []),
    ...(onlyForward || meeting ? [] : [message.disabled ? 'take-in' as const : 'leave-out' as const]),
    'copy-link',
    ...(isMine || meeting ? [] : ['open-request' as const]),
  ];
}

export function MessageActions({ message, isMine, asked, menuAt, onMenu }: MessageActionsProps) {
  const { t } = useI18n();
  const { onAction, readAloud, copied, askingAgain, onlyForward, meeting } = useTalk();
  const isAskingAgain = asked !== undefined && askingAgain === asked;
  const shown = (Object.keys(icons) as Array<keyof typeof icons>)
    .filter(action => {
      if (action === 'copy') return true;
      return !onlyForward && (action === 'edit' ? isMine : isAgain(action) ? asked !== undefined : true);
    });
  const inMenu = messageMenuActions({ message, isMine, readAloud, onlyForward, meeting });
  return (
    <div className={styles.actions} role="toolbar" aria-label={t('chat.talk.actions')}>
      {shown.map(action => {
        const isCopied = action === 'copy' && copied === message.id;
        const isBusy = action === 'again' && isAskingAgain;
        const isOff = isAgain(action) && askingAgain !== undefined;
        const Icon = isCopied ? CheckRounded : icons[action];
        return (
          <Tooltip key={action} disableInteractive title={t(isCopied ? 'chat.talk.copied' : isBusy ? 'chat.talk.askingAgain' : names[action])}>
            <IconButton
              aria-label={t(names[action])}
              aria-busy={isBusy || undefined}
              aria-disabled={isOff || undefined}
              onClick={() => { if (!isOff) onAction(action, isAgain(action) ? asked! : message.id); }}
            >
              {isBusy ? <span className={styles.ring} /> : <Icon />}
            </IconButton>
          </Tooltip>
        );
      })}
      <span role="status" style={visuallyHidden}>{isAskingAgain ? t('chat.talk.askingAgain') : copied === message.id && t('chat.talk.copied')}</span>
      <Tooltip disableInteractive title={t('chat.talk.more')}>
        <IconButton
          aria-label={t('chat.talk.more')}
          aria-haspopup="menu"
          aria-expanded={menuAt !== null}
          onClick={event => onMenu(event.currentTarget)}
        >
          <MoreHorizRounded />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={menuAt} open={menuAt !== null} onClose={() => onMenu(null)}>
        {inMenu.map(action => (
          <MenuItem
            key={action}
            onClick={() => {
              onMenu(null);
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
