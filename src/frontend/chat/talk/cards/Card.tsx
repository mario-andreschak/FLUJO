'use client';

import { useId, useLayoutEffect, useRef, type FormEvent, type ReactNode, type RefObject } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import type { SvgIconComponent } from '@mui/icons-material';
import { CutText } from '@/frontend/components/ui';
import { useUnfold } from '../Steps';
import styles from './Cards.module.css';

/** An answered card goes. The focus then stays in the talk around it instead of falling out of the page. */
function useFocusStays(card: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = card.current;
    const around = element?.parentElement?.closest<HTMLElement>('[tabindex]');
    return () => {
      if (element?.contains(document.activeElement)) around?.focus({ preventScroll: true });
    };
  }, [card]);
}

interface AskCardProps {
  title: string;
  /** `plain`: the person may do something, and nothing waits for it. */
  tone?: 'needs-you' | 'failed' | 'plain';
  from?: string;
  why?: string;
  problem?: string;
  buttons: ReactNode;
  children?: ReactNode;
  onSubmit?: () => void;
}

/** Something waits for the person: open until they answer. */
export function AskCard({ title, tone = 'needs-you', from, why, problem, buttons, children, onSubmit }: AskCardProps) {
  const card = useRef<HTMLElement>(null);
  const titleId = useId();
  useFocusStays(card);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit?.();
  };
  const body = (
    <>
      {children && <div className={styles.inside}>{children}</div>}
      {problem && <p className={styles.problem} role="alert">{problem}</p>}
      {buttons && <div className={styles.buttons}>{buttons}</div>}
    </>
  );
  return (
    <section
      ref={card}
      aria-labelledby={titleId}
      className={[styles.ask, tone === 'failed' && styles.failed, tone === 'plain' && styles.plain].filter(Boolean).join(' ')}
    >
      {from && <p className={styles.from}>{from}</p>}
      <h3 id={titleId} className={styles.title} dir="auto">{title}</h3>
      {why && <p className={styles.why} dir="auto">{why}</p>}
      {onSubmit ? <form noValidate onSubmit={submit}>{body}</form> : body}
    </section>
  );
}

export function Mark({ icon: Icon }: { icon: SvgIconComponent }) {
  return <Icon className={styles.mark} aria-hidden="true" />;
}

/** Work goes on. The words beside it say so. */
export function Working() {
  return <span className={styles.ring} aria-hidden="true" />;
}

interface LineCardProps {
  id: string;
  mark: ReactNode;
  words: string;
  side?: string;
  children?: ReactNode;
}

/** Something that needs nobody: one line, and what is in it opens on demand. */
export function LineCard({ id, mark, words, side, children }: LineCardProps) {
  const [isOpen, toggle] = useUnfold([id]);
  const line = (
    <>
      {mark}
      <span className={styles.about}>
        <CutText className={styles.words} lines={2}>{words}</CutText>
        {side && <span className={styles.side}>{side}</span>}
      </span>
      {children && <ChevronRightRounded className={styles.chevron} />}
    </>
  );
  if (!children) return <div className={styles.line}>{line}</div>;
  return (
    <>
      <button type="button" className={styles.line} aria-expanded={isOpen} onClick={toggle}>{line}</button>
      {isOpen && <div className={styles.opened}>{children}</div>}
    </>
  );
}
