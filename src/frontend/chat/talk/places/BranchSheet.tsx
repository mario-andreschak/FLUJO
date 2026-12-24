'use client';

import { useState } from 'react';
import { MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatStore } from '../../store/react';
import { AnswererField, type Answerer } from '../cards/AnswererField';
import { useBranchTitle } from './useBranchTitle';
import styles from './Places.module.css';

/** A new chat that begins with everything up to a message. This one stays as it is. */
export function BranchSheet({ chatId, messageId, onDone, onClose }: {
  chatId: string;
  messageId: string;
  onDone: (chatId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { branchChat } = useChatActions();
  const title = useBranchTitle(chatId);
  const here = useChatStore(state => state.chats.get(chatId)?.setup?.answerer.name);
  const [answerer, setAnswerer] = useState<Answerer>();
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const start = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      onDone(await branchChat(chatId, messageId, title, answerer));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };
  return (
    <Sheet open title={t('chat.talk.branch')} onClose={onClose}>
      <div className={styles.sheet}>
        <p>{t('chat.branch.help')}</p>
        <AnswererField
          label={t('chat.branch.who')}
          nobody={here ? t('chat.branch.sameAs', { name: here }) : t('chat.branch.same')}
          chosen={answerer}
          onChoose={setAnswerer}
        />
        {problem && <p className={styles.problem} role="alert">{t('chat.card.didNotWork', { problem })}</p>}
        <div className={styles.buttons}>
          <MainButton disabled={isBusy} onClick={() => void start()}>{t('chat.branch.start')}</MainButton>
          <QuietButton onClick={onClose}>{t('chat.card.cancel')}</QuietButton>
        </div>
      </div>
    </Sheet>
  );
}
