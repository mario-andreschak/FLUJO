'use client';

import { visuallyHidden } from '@mui/utils';
import CheckRounded from '@mui/icons-material/CheckRounded';
import ChecklistRounded from '@mui/icons-material/ChecklistRounded';
import RadioButtonUncheckedRounded from '@mui/icons-material/RadioButtonUncheckedRounded';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChecklistItem } from '../types';
import { LineCard, Mark, Working } from './Card';
import styles from './Cards.module.css';

const marks = {
  open: <Mark icon={RadioButtonUncheckedRounded} />,
  now: <Working />,
  done: <Mark icon={CheckRounded} />,
  'left-out': <Mark icon={RemoveRounded} />,
};

const names = {
  open: 'chat.card.itemOpen', now: 'chat.card.itemNow', done: 'chat.card.itemDone', 'left-out': 'chat.card.itemLeftOut',
} as const;

/** The to-do list of the agent: how far it is, and all of it on demand. */
export function ChecklistCard({ id, items }: { id: string; items: readonly ChecklistItem[] }) {
  const { t } = useI18n();
  const counted = items.filter(({ state }) => state !== 'left-out');
  const progress = t('chat.todo.progress', {
    done: counted.filter(({ state }) => state === 'done').length, total: counted.length,
  });
  const now = items.find(({ state }) => state === 'now');
  return (
    <LineCard id={id} mark={<Mark icon={ChecklistRounded} />} words={now ? `${progress}: ${now.text}` : progress}>
      <ul className={styles.list} aria-label={t('chat.todo.title')}>
        {items.map(({ text, state }, index) => (
          <li key={index} className={`${styles.item} ${state === 'now' ? styles.now : ''}`}>
            {marks[state]}
            <span className={state === 'left-out' ? styles.over : undefined} dir="auto">{text}</span>
            <span style={visuallyHidden}>{t(names[state])}</span>
          </li>
        ))}
      </ul>
    </LineCard>
  );
}
