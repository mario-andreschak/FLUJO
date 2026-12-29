'use client';

import { useMemo, type KeyboardEvent } from 'react';
import { ButtonRow, Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { bringIntoView } from '@/frontend/utils/bringIntoView';
import { isPartOfWord, isSendKey } from '@/frontend/utils/keyboard';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { boxIn, withNames } from '../../store';
import { useChatActions } from '../../store/react';
import { useKept } from '../cards/keep';
import { filesOf, textOf } from '../messageContent';
import { Trouble } from '../Trouble';
import { useDoing } from '../useDoing';
import { useStartsNewChat } from './useStartsNewChat';
import styles from './Places.module.css';

/** Changes a message that was already answered. The chat goes on from the changed message; the version before stays. */
export function MessageEditor({ chatId, message, onDone, onClose }: {
  chatId: string;
  message: FlujoChatMessage;
  onDone: (chatId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { sendCorrected } = useChatActions();
  const { text: said, mentions } = useMemo(() => withNames(textOf(message)), [message]);
  const [text, keep, forget] = useKept(boxIn(chatId, `edit:${message.id}`), () => said);
  const { isBusy, problem, run, cancel } = useDoing();
  const files = filesOf(message);
  const skills = message.skills;
  const startsNewChat = useStartsNewChat(chatId);
  const send = () => {
    if (isBusy || (!text.trim() && !files.length)) return;
    void run(async waiting => {
      const version = await sendCorrected(chatId, message.id, { text, mentions, files, skills }, waiting);
      forget();
      return version;
    }, onDone);
  };
  const close = () => {
    cancel();
    onClose();
  };
  const sendWithKey = (event: KeyboardEvent) => {
    if (isPartOfWord(event) || !isSendKey(event)) return;
    if (!event.repeat) send();
    event.preventDefault();
  };
  const leaveWithKey = (event: KeyboardEvent) => {
    if (isPartOfWord(event) || event.key !== 'Escape') return;
    close();
    event.preventDefault();
  };
  return (
    <div ref={bringIntoView} className={styles.editor} data-card tabIndex={-1} onKeyDown={leaveWithKey}>
      <Field
        autoFocus
        multiline
        maxRows={14}
        label={t('chat.edit.title')}
        help={t(startsNewChat ? 'chat.edit.helpNew' : 'chat.edit.help')}
        value={text}
        onChange={event => keep(event.target.value)}
        onKeyDown={sendWithKey}
      />
      <Trouble problem={problem} />
      <ButtonRow>
        <MainButton disabled={isBusy} onClick={send}>{t('chat.card.send')}</MainButton>
        <QuietButton onClick={close}>{t('chat.card.cancel')}</QuietButton>
      </ButtonRow>
    </div>
  );
}
