'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { gapMark } from './talkScroll';
import type { TalkGap } from './types';
import styles from './ReadingColumn.module.css';

/** Stands where messages are missing. They are read when the person comes near. */
export function GapMark({ gap: { fromAbove, fromBelow }, as: Item = 'div' }: { gap: TalkGap; as?: 'div' | 'li' }) {
  const { t } = useI18n();
  return (
    <Item role="listitem" className={styles.day} {...gapMark({ fromAbove, fromBelow })}>{t('chat.talk.loading')}</Item>
  );
}
