'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { OptionList } from '@/frontend/components/ui/OptionList';
import type { Option } from '@/frontend/components/ui/options';
import styles from './MessageBox.module.css';

interface SuggestionsProps {
  id: string;
  /** Empty while the first ones are looked for. */
  options: readonly Option[];
  marked: number;
  onMark: (optionId: string) => void;
}

/** Room for a few of them. With less above the box, they stand below it if there is more room. */
const ENOUGH_ROOM = 200;

/** What fits to the command or name that is being typed, beside the box. Where the page is scrolled, it moves until the list is seen. */
export function Suggestions({ id, options, marked, onMark }: SuggestionsProps) {
  const { t } = useI18n();
  const list = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number>();
  const [isBelow, setIsBelow] = useState(false);
  useLayoutEffect(() => {
    const box = list.current!.parentElement!;
    const page = box.offsetParent;
    if (!page) return undefined;
    const measure = () => {
      const above = box.offsetTop;
      const below = page.clientHeight - above - box.offsetHeight;
      const opensBelow = above < ENOUGH_ROOM && below > above;
      setIsBelow(opensBelow);
      setRoom(opensBelow ? below : above);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [box, box.parentElement!, page]) observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const { top, bottom } = element.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) element.scrollIntoView({ block: 'nearest' });
  }, [room, isBelow, options]);
  return (
    <div ref={list} className={styles.suggestions} data-below={isBelow || undefined} style={{ '--room': room === undefined ? undefined : `${room}px` } as React.CSSProperties}>
      <OptionList id={id} label={t('chat.box.suggestions')} options={options} marked={marked} onMark={onMark} />
      {!options.length && <p className={styles.nothing} role="status">{t('chat.box.searching')}</p>}
    </div>
  );
}
