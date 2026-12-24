'use client';

import { useState } from 'react';
import { Field, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions } from '../../store/react';
import { AnswererField, type Answerer } from '../cards/AnswererField';
import { Trouble } from '../Trouble';
import { useDoing } from '../useDoing';
import styles from './Places.module.css';

/** Another AI reads the chat up to a message and says what it thinks. Its answer comes into the talk. */
export function AskSheet({ chatId, messageId, onClose }: { chatId: string; messageId: string; onClose: () => void }) {
  const { t } = useI18n();
  const { askAnotherAi } = useChatActions();
  const [answerer, setAnswerer] = useState<Answerer>();
  const [question, setQuestion] = useState('');
  const { isBusy, problem, run } = useDoing();
  const ask = () => void run(() => askAnotherAi(chatId, messageId, { answerer, question: question.trim() }), onClose);
  return (
    <Sheet open title={t('chat.talk.compare')} onClose={onClose}>
      <form
        className={styles.sheet}
        onSubmit={event => {
          event.preventDefault();
          ask();
        }}
      >
        <p>{t('chat.ask.help')}</p>
        <AnswererField label={t('chat.ask.who')} nobody={t('chat.ask.anybody')} chosen={answerer} onChoose={setAnswerer} />
        <Field
          multiline
          label={t('chat.ask.question')}
          value={question}
          onChange={event => setQuestion(event.target.value)}
        />
        <Trouble problem={problem} />
        <div className={styles.buttons}>
          <MainButton type="submit" autoFocus disabled={isBusy}>{t('chat.ask.ask')}</MainButton>
          <QuietButton onClick={onClose}>{t('chat.card.cancel')}</QuietButton>
        </div>
      </form>
    </Sheet>
  );
}
