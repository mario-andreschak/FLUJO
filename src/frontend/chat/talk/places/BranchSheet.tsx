'use client';

import { useState } from 'react';
import { MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatStore } from '../../store/react';
import { AnswererField, useAnswerers, type Answerer } from '../cards/AnswererField';
import { Trouble } from '../Trouble';
import { useDoing } from '../useDoing';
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
  const offered = useAnswerers();
  const [answerer, setAnswerer] = useState<Answerer>();
  const { isBusy, problem, run, cancel } = useDoing();
  const close = () => {
    cancel();
    onClose();
  };
  return (
    <Sheet open title={t('chat.talk.branch')} onClose={close}>
      <div className={styles.sheet}>
        <p>{t('chat.branch.help')}</p>
        <AnswererField
          offered={offered}
          label={t('chat.branch.who')}
          nobody={here ? t('chat.branch.sameAs', { name: here }) : t('chat.branch.same')}
          chosen={answerer}
          onChoose={setAnswerer}
        />
        <Trouble problem={problem} />
        <div className={styles.buttons}>
          <MainButton
            disabled={isBusy}
            onClick={() => void run(waiting => branchChat(chatId, messageId, title, { ...waiting, answerer }), onDone)}
          >
            {t('chat.branch.start')}
          </MainButton>
          <QuietButton onClick={close}>{t('chat.card.cancel')}</QuietButton>
        </div>
      </div>
    </Sheet>
  );
}
