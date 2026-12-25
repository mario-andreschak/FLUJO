'use client';

import { useState } from 'react';
import uniqBy from 'lodash/uniqBy';
import { Field, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions } from '../../store/react';
import { AnswererField, useAnswerers, type Answerer } from '../cards/AnswererField';
import { Trouble } from '../Trouble';
import { useDoing } from '../useDoing';
import styles from './Places.module.css';

/** Other AIs read the chat up to a message and say what they think. Their answers come into the talk. */
export function AskSheet({ chatId, messageId, onClose }: { chatId: string; messageId: string; onClose: () => void }) {
  const { t } = useI18n();
  const { askAnotherAi } = useChatActions();
  const offered = useAnswerers();
  const [answerers, setAnswerers] = useState<readonly Answerer[]>([]);
  const [question, setQuestion] = useState('');
  const { isBusy, problem, run } = useDoing();
  const ask = () => void run(() => askAnotherAi(chatId, messageId, { answerers, question: question.trim() }), onClose);
  const choose = (place: number, next: Answerer | undefined) => setAnswerers(uniqBy(
    [...answerers.slice(0, place), ...next ? [next] : [], ...answerers.slice(place + 1)],
    ({ kind, id }) => `${kind}:${id}`,
  ));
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
        {[...answerers, undefined].map((chosen, place) => (
          <AnswererField
            key={place}
            offered={offered}
            label={t(place ? 'chat.ask.alsoAsk' : 'chat.ask.who')}
            nobody={t(place ? 'chat.ask.nobodyElse' : 'chat.ask.anybody')}
            chosen={chosen}
            onChoose={next => choose(place, next)}
          />
        ))}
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
