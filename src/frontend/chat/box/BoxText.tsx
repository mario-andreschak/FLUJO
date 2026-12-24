'use client';

import { useMemo, useRef, type ComponentProps, type Ref } from 'react';
import type { Mentions } from '../store';
import { markedParts } from './writing';
import styles from './MessageBox.module.css';

const afterLastLine = '\u200b';

interface BoxTextProps extends Omit<ComponentProps<'textarea'>, 'value' | 'ref'> {
  ref: Ref<HTMLTextAreaElement>;
  value: string;
  mentions?: Mentions;
}

/**
 * The text field. The same text stands invisibly behind it: it makes the field as high as the text, and marks names
 * and words that mean something.
 */
export function BoxText({ ref, value, mentions, ...field }: BoxTextProps) {
  const behind = useRef<HTMLDivElement>(null);
  const parts = useMemo(() => markedParts(value, mentions), [value, mentions]);
  return (
    <div className={styles.text}>
      <div ref={behind} className={styles.behind} aria-hidden="true">
        {parts.map(({ text, isMarked }, index) => isMarked ? <mark key={index}>{text}</mark> : text)}
        {afterLastLine}
      </div>
      <textarea
        {...field}
        ref={ref}
        className={styles.field}
        value={value}
        rows={1}
        autoComplete="off"
        onScroll={({ currentTarget }) => { behind.current!.scrollTop = currentTarget.scrollTop; }}
      />
    </div>
  );
}
