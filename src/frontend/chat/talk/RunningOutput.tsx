'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { TextBlock } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './ReadingColumn.module.css';

/** The newest lines of something that runs. They move on by themselves, and stand still while somebody reads further up in them. */
export function RunningOutput({ text }: { text: string }) {
  const { t } = useI18n();
  const box = useRef<HTMLPreElement>(null);
  const [read, setRead] = useState<string>();
  const shown = read ?? text;
  useLayoutEffect(() => {
    if (read === undefined) box.current!.scrollTop = box.current!.scrollHeight;
  }, [read, shown]);
  return (
    <TextBlock
      ref={box}
      text={shown}
      label={t('chat.step.did.answer')}
      scrolls
      className={styles.output}
      onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
        const isAtEnd = scrollHeight - scrollTop - clientHeight < 2;
        setRead(before => isAtEnd ? undefined : before ?? text);
      }}
    />
  );
}
