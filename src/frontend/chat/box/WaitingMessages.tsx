'use client';

import CloseRounded from '@mui/icons-material/CloseRounded';
import { IconButton } from '@mui/material';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { waitingMessages, withNames, type OwnMessage } from '../store';
import { useChatActions, useChatStore, useWithUploads } from '../store/react';
import styles from './Above.module.css';

interface WaitingMessageProps {
  chatId: string;
  message: OwnMessage;
  onEdit: (messageId: string) => void;
  /** The message is not here any more: the cursor goes into the text. */
  onGone: () => void;
}

function WaitingMessage({ chatId, message, onEdit, onGone }: WaitingMessageProps) {
  const { t, tp, formatNumber } = useI18n();
  const store = useChatActions();
  const { clientId, files, when, state, problem, reason, uploaded } = message;
  const { text } = withNames(message.text);
  const words = text.replace(/\s+/g, ' ').trim() || (files ?? []).map(file => file.name).join(', ');
  const remark = problem
    ? t(problem.key as TranslationKey)
    : state === 'failed' ? reason ?? t('chat.page.messageRefused') : undefined;
  const share = uploaded !== undefined && formatNumber(uploaded, { style: 'percent', maximumFractionDigits: 0 });
  return (
    <li className={styles.waiting}>
      <span className={styles.words}>
        <CutText component="span" variant="inherit" lines={2}>{words}</CutText>
        {remark && <span className={styles.remark} role="status">{remark}</span>}
        {!remark && (share || when === 'now') && (
          <span className={styles.quiet}>{share ? t('chat.talk.uploading', { share }) : t('chat.box.waitsForGoodMoment')}</span>
        )}
        {Boolean(text.trim() && files?.length) && <span className={styles.quiet}>{tp('chat.box.withFiles', files!.length)}</span>}
      </span>
      {state === 'failed'
        ? <QuietButton className={styles.act} onClick={() => void store.tryAgain(chatId, clientId)}>{t('chat.talk.tryAgain')}</QuietButton>
        : when === 'after' && (
          <QuietButton
            className={styles.act}
            onClick={() => {
              void store.changeMessage(chatId, clientId, { when: 'now' });
              onGone();
            }}
          >
            {t('chat.box.sendNow')}
          </QuietButton>
        )}
      <IconButton
        className={styles.icon}
        aria-label={t('chat.box.changeMessage', { text: words })}
        title={t('chat.talk.edit')}
        onClick={() => onEdit(clientId)}
      >
        <ActionIcon.Edit />
      </IconButton>
      <IconButton
        className={styles.icon}
        aria-label={t('chat.box.removeMessage', { text: words })}
        title={t('chat.box.takeBack')}
        onClick={() => {
          void store.removeMessage(chatId, clientId);
          onGone();
        }}
      >
        <CloseRounded />
      </IconButton>
    </li>
  );
}

/** Messages that wait until the agent takes them. */
export function WaitingMessages({ chatId, ...rest }: Omit<WaitingMessageProps, 'message'>) {
  const { t } = useI18n();
  const messages = useWithUploads(useChatStore(({ chats }) => waitingMessages(chats.get(chatId))));
  if (!messages.length) return null;
  return (
    <ul className={styles.list} aria-label={t('chat.box.waiting')}>
      {messages.map(message => <WaitingMessage key={message.clientId} {...rest} chatId={chatId} message={message} />)}
    </ul>
  );
}
