'use client';

import { useState } from 'react';
import { ButtonRow, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { BranchHalf } from '../../api';
import type { Waiting } from '../../store';
import { useChatStore } from '../../store/react';
import { AnswererField, useAnswerers, type Answerer } from '../cards/AnswererField';
import { Trouble } from '../Trouble';
import { useDoing } from '../useDoing';
import { useStartsNewChat } from './useStartsNewChat';
import cards from '../cards/Cards.module.css';
import styles from './Places.module.css';

const words = {
  branch: { title: 'chat.talk.branch', who: 'chat.branch.who', start: 'chat.branch.start' },
  again: { title: 'chat.talk.againWith', who: 'chat.again.who', start: 'chat.talk.again' },
} as const;

const halves = [
  ['head', 'chat.branch.head', 'chat.branch.help'],
  ['tail', 'chat.branch.tail', 'chat.branch.helpTail'],
] as const satisfies Array<[BranchHalf, TranslationKey, TranslationKey]>;

/** The chat goes on in another one with everything up to a message or from it on, or the message gets another answer. Another AI may do it. */
export function BranchSheet({ as, chatId, start, onDone, onClose }: {
  as: keyof typeof words;
  chatId: string;
  /** Returns the chat that goes on. */
  start: (options: Required<Waiting> & { answerer?: Answerer; half?: BranchHalf }) => Promise<string>;
  onDone: (chatId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const here = useChatStore(state => state.chats.get(chatId)?.setup?.answerer.name);
  const startsNewChat = useStartsNewChat(chatId);
  const offered = useAnswerers();
  const [answerer, setAnswerer] = useState<Answerer>();
  const [half, setHalf] = useState<BranchHalf>('head');
  const { isBusy, problem, run, cancel } = useDoing();
  const close = () => {
    cancel();
    onClose();
  };
  return (
    <Sheet open title={t(words[as].title)} onClose={close}>
      <div className={styles.sheet}>
        {as === 'branch' && (
          <fieldset className={cards.choices}>
            <legend>{t('chat.branch.what')}</legend>
            {halves.map(([value, name]) => (
              <label key={value} className={cards.choice}>
                <input type="radio" name="branch" checked={half === value} onChange={() => setHalf(value)} />
                {t(name)}
              </label>
            ))}
          </fieldset>
        )}
        <p>{t(as === 'branch' ? halves.find(([value]) => value === half)![2] : startsNewChat ? 'chat.again.helpNew' : 'chat.again.help')}</p>
        <AnswererField
          offered={offered}
          label={t(words[as].who)}
          nobody={as === 'again' ? t('chat.card.choose') : here ? t('chat.branch.sameAs', { name: here }) : t('chat.branch.same')}
          chosen={answerer}
          onChoose={setAnswerer}
        />
        <Trouble problem={problem} />
        <ButtonRow>
          <MainButton
            disabled={isBusy || (as === 'again' && !answerer)}
            onClick={() => void run(waiting => start({ ...waiting, answerer, ...(as === 'branch' ? { half } : {}) }), onDone)}
          >
            {t(words[as].start)}
          </MainButton>
          <QuietButton onClick={close}>{t('chat.card.cancel')}</QuietButton>
        </ButtonRow>
      </div>
    </Sheet>
  );
}
