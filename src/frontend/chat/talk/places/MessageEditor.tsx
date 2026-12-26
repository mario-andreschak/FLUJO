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
import { useBranchTitle } from './useBranchTitle';
import styles from './Places.module.css';

/** Changes a message that was already answered. What was said stays; the changed message goes on in a new chat. */
export function MessageEditor({ chatId, message, onDone, onClose }: {
  chatId: string;
  message: FlujoChatMessage;
  onDone: (chatId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { sendInBranch } = useChatActions();
  const title = useBranchTitle(chatId);
  const { text: said, mentions } = useMemo(() => withNames(textOf(message)), [message]);
  const [text, keep, forget] = useKept(boxIn(chatId, `edit:${message.id}`), () => said);
  const { isBusy, problem, run, cancel } = useDoing();
  const files = filesOf(message);
  const send = () => {
    if (isBusy || (!text.trim() && !files.length)) return;
    void run(async waiting => {
      const branch = await sendInBranch(chatId, message.id, { text, mentions, files }, title, waiting);
      forget();
      return branch;
    }, onDone);
  };
  const close = () => {
    cancel();
    onClose();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isPartOfWord(event)) return;
    if (event.key === 'Escape') close();
    else if (!isSendKey(event)) return;
    else if (!event.repeat) send();
    event.preventDefault();
  };
  return (
    <div ref={bringIntoView} className={styles.editor}>
      <Field
        autoFocus
        multiline
        maxRows={14}
        label={t('chat.edit.title')}
        help={t('chat.edit.help')}
        value={text}
        onChange={event => keep(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Trouble problem={problem} />
      <ButtonRow>
        <MainButton disabled={isBusy} onClick={send}>{t('chat.card.send')}</MainButton>
        <QuietButton onClick={close}>{t('chat.card.cancel')}</QuietButton>
      </ButtonRow>
    </div>
  );
}
