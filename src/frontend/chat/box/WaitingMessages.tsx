'use client';

import CloseRounded from '@mui/icons-material/CloseRounded';
import { IconButton } from '@mui/material';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { withNames, type OwnMessage } from '../store';
import { useChatActions } from '../store/react';
import styles from './Above.module.css';

interface WaitingMessageProps {
  chatId: string;
  message: OwnMessage;
  /** The message is not here any more: the cursor goes into the text. */
  onGone: () => void;
}

function WaitingMessage({ chatId, message, onGone }: WaitingMessageProps) {
  const { t, tp } = useI18n();
  const store = useChatActions();
  const { clientId, files, when, state, problem, reason } = message;
  const { text } = withNames(message.text);
  const words = text.replace(/\s+/g, ' ').trim() || (files ?? []).map(file => file.name).join(', ');
  const remark = problem
    ? t(problem.key as TranslationKey)
    : state === 'failed' ? reason ?? t('chat.page.messageRefused') : undefined;
  return (
    <li className={styles.waiting}>
      <span className={styles.words}>
        <CutText component="span" variant="inherit" lines={2}>{words}</CutText>
        {remark && <span className={styles.remark} role="status">{remark}</span>}
        {!remark && when === 'now' && <span className={styles.quiet}>{t('chat.box.waitsForGoodMoment')}</span>}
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
        onClick={() => void store.editMessage(chatId, clientId).then(onGone)}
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
export function WaitingMessages({ messages, ...rest }: Omit<WaitingMessageProps, 'message'> & { messages: readonly OwnMessage[] }) {
  const { t } = useI18n();
  if (!messages.length) return null;
  return (
    <ul className={styles.list} aria-label={t('chat.box.waiting')}>
      {messages.map(message => <WaitingMessage key={message.clientId} {...rest} message={message} />)}
    </ul>
  );
}
