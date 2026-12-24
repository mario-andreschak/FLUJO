'use client';

import BlockRounded from '@mui/icons-material/BlockRounded';
import CheckRounded from '@mui/icons-material/CheckRounded';
import HelpOutlineRounded from '@mui/icons-material/HelpOutlineRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TalkStep } from '../types';
import { answeredOf } from './answered';
import { LineCard, Mark } from './Card';
import { toolRequestOf } from './request';
import styles from './Cards.module.css';

/** One line that says what the person decided. */
export function AnsweredCard({ id, step }: { id: string; step: TalkStep }) {
  const { t, tp } = useI18n();
  const { kind, said } = answeredOf(step);
  const [first] = said;
  const whole = kind === 'no' && said.length === 0 ? toolRequestOf(step.toolName, step.arguments).whole : '';
  const words = {
    answer: said.length === 1
      ? t('chat.card.youAnswered', { answer: first.answer ?? '' })
      : tp('chat.card.youAnsweredMany', said.length),
    'no-answer': t('chat.card.youDidNotAnswer'),
    yes: t('chat.card.youSaidYes', { question: first?.question ?? '' }),
    no: first ? t('chat.card.youSaidNo', { question: first.question }) : t('chat.card.youDidNotAllow', { what: whole.split('\n')[0] || step.toolName }),
    'too-late': t('chat.card.nobodyAnswered', { question: first?.question ?? '' }),
  }[kind];
  const icon = kind === 'no' ? BlockRounded : kind === 'answer' || kind === 'yes' ? CheckRounded : HelpOutlineRounded;
  return (
    <LineCard id={id} mark={<Mark icon={icon} />} words={words}>
      {whole
        ? <pre className={styles.code}>{whole}</pre>
        : said.length > 0 && (
          <dl className={styles.said}>
            {said.map(({ question, answer }) => (
              <div key={question}>
                <dt dir="auto">{question}</dt>
                {answer && <dd dir="auto">{answer}</dd>}
              </div>
            ))}
          </dl>
        )}
    </LineCard>
  );
}
