'use client';

import { useState, type KeyboardEvent } from 'react';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { useChatActions } from '../../store/react';
import { useKept } from '../cards/keep';
import { mediaOf, textOf } from '../messageContent';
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
  const [text, setText] = useKept(`edit:${message.id}`, () => textOf(message));
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const files = mediaOf(message).flatMap(({ name, mimeType, url, data }, index) => {
    const uri = url ?? (data && `data:${mimeType ?? 'application/octet-stream'};base64,${data}`);
    return uri ? [{ id: `${message.id}:${index}`, uri, name: name ?? '', mimeType }] : [];
  });
  const send = async () => {
    if (isBusy || (!text.trim() && !files.length)) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const branch = await sendInBranch(chatId, message.id, { text, ...(files.length ? { files } : {}) }, title);
      setText(textOf(message));
      onDone(branch);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') onClose();
    else if (event.key === 'Enter' && !event.shiftKey) void send();
    else return;
    event.preventDefault();
  };
  return (
    <div className={styles.editor}>
      <Field
        autoFocus
        multiline
        maxRows={14}
        label={t('chat.edit.title')}
        help={t('chat.edit.help')}
        error={problem && t('chat.card.didNotWork', { problem })}
        value={text}
        onChange={event => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className={styles.buttons}>
        <MainButton disabled={isBusy} onClick={() => void send()}>{t('chat.card.send')}</MainButton>
        <QuietButton onClick={onClose}>{t('chat.card.cancel')}</QuietButton>
      </div>
    </div>
  );
}
