'use client';

import { useId, type FormEvent, type MouseEventHandler, type ReactNode, type RefObject } from 'react';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import ButtonRow from './ButtonRow';
import styles from '@/frontend/chat/talk/cards/Cards.module.css';

interface NeedsYouCardProps {
  title: string;
  tone?: 'needs-you' | 'failed' | 'plain' | 'quiet';
  from?: string;
  why?: string;
  problem?: ReactNode;
  buttons: ReactNode;
  children?: ReactNode;
  onSubmit?: () => void;
  elementRef?: RefObject<HTMLElement | null>;
  onButtonsClickCapture?: MouseEventHandler;
}

/** The one card for work that waits for a person. */
export default function NeedsYouCard({
  title,
  tone = 'needs-you',
  from,
  why,
  problem,
  buttons,
  children,
  onSubmit,
  elementRef,
  onButtonsClickCapture,
}: NeedsYouCardProps) {
  const titleId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit?.();
  };
  const body = (
    <>
      {children && <div className={styles.inside}>{children}</div>}
      {problem && <div className={styles.problem}>{problem}</div>}
      {buttons && <ButtonRow data-buttons className={styles.buttons} onClickCapture={onButtonsClickCapture}>{buttons}</ButtonRow>}
    </>
  );
  return (
    <section
      ref={elementRef}
      tabIndex={-1}
      data-card
      data-asks={tone === 'quiet' ? undefined : ''}
      aria-labelledby={titleId}
      className={[styles.ask, tone === 'failed' && styles.failed, tone === 'plain' && styles.plain, tone === 'quiet' && styles.oneLine].filter(Boolean).join(' ')}
    >
      {from && <p className={styles.from}>{from}</p>}
      <h3 id={titleId} className={styles.title} dir="auto">{tone === 'failed' && <ErrorOutlineRounded aria-hidden />}{title}</h3>
      {why && <p className={styles.why} dir="auto">{why}</p>}
      {onSubmit ? <form noValidate onSubmit={submit}>{body}</form> : body}
    </section>
  );
}
