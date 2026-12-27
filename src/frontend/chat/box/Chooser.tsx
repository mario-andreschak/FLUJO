'use client';

import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Popover, type PopoverActions } from '@mui/material';
import { CutText, QuietButton } from '@/frontend/components/ui';
import styles from './Chooser.module.css';

const canBeChosen = 'button:not(:disabled), a[href], input:not(:disabled)';

/** Up and down go from choice to choice. A field and a group of round buttons keep the keys they need. */
function goAlong(event: KeyboardEvent<HTMLElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const here = document.activeElement;
  if (step === undefined || event.defaultPrevented || here?.matches('[type=radio], textarea')) return;
  const choices = [...event.currentTarget.querySelectorAll<HTMLElement>(canBeChosen)];
  const next = choices[choices.indexOf(here as HTMLElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

export interface ChooserProps {
  /** What is chosen here, for screen readers. */
  label: string;
  /** What is chosen now. */
  value: string;
  icon?: ReactNode;
  open: boolean;
  onOpen: () => void;
  /** Closed, with or without a choice: the cursor goes back into the text. */
  onClose: () => void;
  className?: string;
  /** What the tour points at. */
  tour?: string;
  isMissing?: boolean;
  /** Read only while it is open. */
  children: ReactNode;
}

/** One quiet button under the text. It opens its choices in place, on the side with more room, also where there is no room for the button. */
export function Chooser({ label, value, icon, open, onOpen, onClose, className, tour, isMissing, children }: ChooserProps) {
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<PopoverActions>(null);
  const [isBelow, setIsBelow] = useState(false);
  const place = useCallback(() => button.current?.offsetParent ? button.current : button.current?.parentElement ?? null, []);
  const standAtButton = useCallback((content: HTMLElement | null) => {
    if (!content) return undefined;
    const { top = 0, bottom = 0 } = place()?.getBoundingClientRect() ?? {};
    setIsBelow(window.innerHeight - bottom > top);
    const observer = new ResizeObserver(() => popover.current?.updatePosition());
    observer.observe(content);
    return () => observer.disconnect();
  }, [place]);
  return (
    <>
      <QuietButton
        ref={button}
        data-tour={tour}
        className={[styles.button, isMissing ? styles.missing : '', className].join(' ')}
        startIcon={icon}
        aria-label={`${label}: ${value}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onOpen}
      >
        <CutText component="span" variant="inherit">{value}</CutText>
      </QuietButton>
      <Popover
        action={popover}
        open={open}
        onClose={onClose}
        anchorEl={open ? place : undefined}
        anchorOrigin={{ vertical: isBelow ? 'bottom' : 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: isBelow ? 'top' : 'bottom', horizontal: 'left' }}
        transitionDuration={0}
        disableRestoreFocus
        slotProps={{ paper: { className: isBelow ? `${styles.paper} ${styles.below}` : styles.paper, 'aria-label': label, role: 'dialog', onKeyDown: goAlong } }}
      >
        <div ref={standAtButton} className={styles.content}>{children}</div>
      </Popover>
    </>
  );
}
