'use client';

import { useId, useState } from 'react';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { AskCard } from './Card';
import { useKept } from './keep';
import { useMatter } from './matterCards';
import styles from './Cards.module.css';

type Asked = MatterOptions['question'][number];

interface Choice {
  chosen: string[];
  own: string;
}

/** The server adds this to the choices of a question that takes own words. The card has a field for them. */
const OWN_WORDS = 'Type your own answer';

function answersOf({ chosen, own }: Choice): string[] {
  return own.trim() ? [...chosen, own.trim()] : chosen;
}

function Choices({ asked, isOnly, choice, isMissing, onChange }: {
  asked: Asked;
  isOnly: boolean;
  choice: Choice;
  isMissing: boolean;
  onChange: (choice: Choice) => void;
}) {
  const { t } = useI18n();
  const name = useId();
  const options = asked.options.filter(option => option !== OWN_WORDS);
  const takesOwnWords = asked.custom !== false || options.length === 0;
  const choose = (option: string, isChosen: boolean) => onChange(asked.multiple
    ? { ...choice, chosen: options.filter(other => other === option ? isChosen : choice.chosen.includes(other)) }
    : { chosen: [option], own: '' });
  const write = (own: string) => onChange({ chosen: asked.multiple || !own ? choice.chosen : [], own });
  return (
    <fieldset className={styles.choices} aria-label={isOnly ? asked.prompt : undefined}>
      {!isOnly && <legend dir="auto">{asked.prompt}</legend>}
      {options.map(option => (
        <label key={option} className={styles.choice}>
          <input
            type={asked.multiple ? 'checkbox' : 'radio'}
            name={name}
            checked={choice.chosen.includes(option)}
            onChange={event => choose(option, event.target.checked)}
          />
          <span dir="auto">{option}</span>
        </label>
      ))}
      {takesOwnWords && (
        <Field
          label={t(options.length ? 'chat.card.ownAnswer' : 'chat.question.answerLabel')}
          multiline
          maxRows={8}
          value={choice.own}
          onChange={event => write(event.target.value)}
        />
      )}
      {isMissing && <p className={styles.problem} role="alert">{t('chat.card.answerMissing')}</p>}
    </fieldset>
  );
}

export function QuestionCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const questions = (matter.options as MatterOptions['question'] | undefined)
    ?? [{ prompt: matter.text, options: [] }];
  const [choices, setChoices] = useKept<Choice[]>(matter.id, () => questions.map(() => ({ chosen: [], own: '' })));
  const [hasTried, setTried] = useState(false);
  const isOnly = questions.length === 1;
  const send = () => {
    const answers = choices.map(answersOf);
    if (answers.every(given => given.length > 0)) answer({ action: 'answer', answers });
    else setTried(true);
  };
  return (
    <AskCard
      from={from}
      title={isOnly ? questions[0].prompt : matter.text || t('chat.card.questions')}
      why={matter.why}
      problem={problem}
      onSubmit={send}
      buttons={(
        <>
          <MainButton type="submit">{t('chat.card.send')}</MainButton>
          {offers('decline') && (
            <QuietButton onClick={() => answer({ action: 'decline' })}>{t('chat.card.dontAnswer')}</QuietButton>
          )}
        </>
      )}
    >
      {questions.map((asked, index) => (
        <Choices
          key={index}
          asked={asked}
          isOnly={isOnly}
          choice={choices[index]}
          isMissing={hasTried && answersOf(choices[index]).length === 0}
          onChange={choice => setChoices(choices.map((other, at) => at === index ? choice : other))}
        />
      ))}
    </AskCard>
  );
}
