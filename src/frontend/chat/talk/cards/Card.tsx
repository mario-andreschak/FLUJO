'use client';

import { useLayoutEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import type { SvgIconComponent } from '@mui/icons-material';
import { CutText, NeedsYouCard } from '@/frontend/components/ui';
import { goOnWriting } from '@/frontend/utils/messageField';
import type { ChatProblem } from '../../store';
import { useUnfold } from '../Steps';
import { Trouble } from '../Trouble';
import styles from './Cards.module.css';

/**
 * An answered card goes. The focus then goes on to the next card that asks, or to the message box where the person
 * writes on, and stays in the talk where there is none. The next card comes into view once the answered one has left its room to the others.
 */
function useFocusStays(card: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = card.current;
    const talk = element?.closest<HTMLElement>('[role="list"], [data-cards]');
    return () => {
      if (!element?.contains(document.activeElement)) return;
      const cards = [...talk?.querySelectorAll<HTMLElement>('[data-asks]') ?? []].filter(other => other !== element);
      const next = cards.find(other => element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
      const asking = next ?? cards[0];
      if (!asking) {
        if (!talk?.closest('aside') && goOnWriting()) return;
        [...talk?.querySelectorAll<HTMLElement>('[data-message][tabindex]') ?? []].at(-1)?.focus({ preventScroll: true });
        return;
      }
      asking.focus({ preventScroll: true });
      queueMicrotask(() => asking.scrollIntoView({ block: 'nearest' }));
    };
  }, [card]);
}

/** An answered card goes, and the next one can stand under the pointer when the second click of a double click comes. */
function ignoreSecondClick(event: MouseEvent) {
  if (event.detail <= 1) return;
  event.preventDefault();
  event.stopPropagation();
}

interface AskCardProps {
  title: string;
  /** `plain`: the person may do something, and nothing waits for it. `quiet`: the same in one line that is no card. */
  tone?: 'needs-you' | 'failed' | 'plain' | 'quiet';
  from?: string;
  why?: string;
  problem?: ChatProblem;
  buttons: ReactNode;
  children?: ReactNode;
  onSubmit?: () => void;
}

/** Something waits for the person: open until they answer. */
export function AskCard({ title, tone = 'needs-you', from, why, problem, buttons, children, onSubmit }: AskCardProps) {
  const card = useRef<HTMLElement>(null);
  useFocusStays(card);
  return (
    <NeedsYouCard
      elementRef={card}
      title={title}
      tone={tone}
      from={from}
      why={why}
      problem={problem && <Trouble problem={problem} />}
      buttons={buttons}
      onSubmit={onSubmit}
      onButtonsClickCapture={ignoreSecondClick}
    >
      {children}
    </NeedsYouCard>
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
  /** A sentence of FLUJO itself is never cut, however narrow the page is. */
  isWhole?: boolean;
  side?: string;
  children?: ReactNode;
}

/** Something that needs nobody: one line, and what is in it opens on demand. */
export function LineCard({ id, mark, words, isWhole = false, side, children }: LineCardProps) {
  const [isOpen, toggle] = useUnfold([id]);
  const line = (
    <>
      {mark}
      <span className={styles.about}>
        {isWhole ? <span className={styles.words}>{words}</span> : <CutText className={styles.words} lines={2}>{words}</CutText>}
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
