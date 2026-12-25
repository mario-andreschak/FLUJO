'use client';

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Buttons, Trouble } from '../pieces';
import { useDoing } from '../useDoing';
import styles from './Meeting.module.css';

/** Something a person may want of a meeting: a button until they do, and then what it needs to know. */
export function WishForm({ opens, does, isReady, onDo, onOpen, children }: {
  /** What the button says while it is closed. */
  opens: string;
  does: string;
  isReady: boolean;
  onDo: () => Promise<unknown>;
  /** Begins with empty fields. */
  onOpen: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [isOpen, setOpen] = useState(false);
  const { isBusy, problem, start } = useDoing();
  const id = useId();
  const place = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(isOpen);
  /** The form and the button take each other's place, and the keyboard stays with them. */
  useLayoutEffect(() => {
    if (isOpen !== wasOpen.current) place.current?.querySelector<HTMLElement>('input, textarea, [role="combobox"], button')?.focus();
    wasOpen.current = isOpen;
  }, [isOpen]);
  const button = (
    <Buttons>
      <QuietButton size="small" aria-expanded={false} onClick={() => { onOpen(); setOpen(true); }}>{opens}</QuietButton>
    </Buttons>
  );
  const form = () => (
    <form
      aria-labelledby={id}
      className={styles.form}
      onSubmit={event => {
        event.preventDefault();
        if (isReady && !isBusy) void start(onDo).then(isDone => { if (isDone) setOpen(false); });
      }}
    >
      <h4 id={id}>{opens}</h4>
      {children}
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
      <Buttons>
        <MainButton type="submit" size="small" disabled={!isReady || isBusy}>{does}</MainButton>
        <QuietButton size="small" onClick={() => setOpen(false)}>{t('common.cancel')}</QuietButton>
      </Buttons>
    </form>
  );
  return <div ref={place}>{isOpen ? form() : button}</div>;
}
