'use client';

import BlockRounded from '@mui/icons-material/BlockRounded';
import CheckRounded from '@mui/icons-material/CheckRounded';
import HelpOutlineRounded from '@mui/icons-material/HelpOutlineRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TalkStep } from '../types';
import type { Answered } from './answered';
import { LineCard, Mark } from './Card';
import { toolRequestOf } from './request';
import styles from './Cards.module.css';

/** One line that says what the person decided. */
export function AnsweredCard({ id, step, answered: { kind, said, instead } }: { id: string; step: TalkStep; answered: Answered }) {
  const { t, tp } = useI18n();
  const [first] = said;
  const inWords = (answer: string | boolean = '') => typeof answer === 'string' ? answer : t(answer ? 'chat.card.yes' : 'chat.card.no');
  const request = kind === 'no' && !first ? toolRequestOf({ ...step, tool: step.toolName }, t) : undefined;
  const { whole = '', plan } = request ?? {};
  const what = plan?.name ?? plan?.about ?? (whole.split('\n')[0] || step.toolName);
  const words = {
    answer: said.length === 1
      ? t('chat.card.youAnswered', { answer: inWords(first.answer) })
      : tp('chat.card.youAnsweredMany', said.length),
    'no-answer': t('chat.card.youDidNotAnswer'),
    yes: t('chat.card.youSaidYes', { question: first?.question ?? '' }),
    no: first ? t('chat.card.youSaidNo', { question: first.question }) : t('chat.card.youDidNotAllow', { what }),
    message: t('chat.card.youWroteInstead', { question: first?.question ?? '' }),
    'too-late': t('chat.card.nobodyAnswered', { question: first?.question ?? '' }),
    nobody: t('chat.card.nobodyAsked', { question: first?.question ?? '' }),
  }[kind];
  const pairs = instead ? [...said, { question: t('chat.card.wordToTheAi'), answer: instead }] : said;
  const icon = kind === 'no' ? BlockRounded : kind === 'answer' || kind === 'yes' ? CheckRounded : HelpOutlineRounded;
  return (
    <LineCard id={id} mark={<Mark icon={icon} />} words={words}>
      {whole && <pre className={styles.code} tabIndex={0}>{whole}</pre>}
      {(whole ? instead : pairs.length > 0) && (
        <dl className={styles.said}>
          {pairs.map(({ question, answer }) => (
            <div key={question}>
              <dt dir="auto">{question}</dt>
              {answer !== undefined && <dd dir="auto">{inWords(answer)}</dd>}
            </div>
          ))}
        </dl>
      )}
    </LineCard>
  );
}
