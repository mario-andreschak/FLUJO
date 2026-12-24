'use client';

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CircularProgress } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import CheckRounded from '@mui/icons-material/CheckRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import PauseRounded from '@mui/icons-material/PauseRounded';
import PriorityHighRounded from '@mui/icons-material/PriorityHighRounded';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useDuration } from '@/frontend/hooks/useDuration';
import { isGone } from '../store/asking';
import type { ProgressSection } from './place';
import type { ServerCopy } from './useServerCopy';
import type { Work } from './useWork';
import styles from './pieces.module.css';

export const sectionId = (section: ProgressSection) => `chat-details-${section}`;

export function Section({ title, section, children }: {
  title: string;
  /** Set when something outside leads here. */
  section?: ProgressSection;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={section ? sectionId(section) : id}>
      <h3 id={section ? sectionId(section) : id} tabIndex={section ? -1 : undefined}>{title}</h3>
      {children}
    </section>
  );
}

export type MarkState = 'open' | 'working' | 'paused' | 'needs-you' | 'done' | 'failed' | 'stopped';

const marks: Record<MarkState, ReactNode> = {
  open: <span className={styles.circle} />,
  working: <span className={styles.ring} />,
  paused: <PauseRounded />,
  'needs-you': <PriorityHighRounded className={styles.wait} />,
  done: <CheckRounded />,
  failed: <CloseRounded className={styles.bad} />,
  stopped: <RemoveRounded />,
};

/** The state as a small picture for the eyes and as a word for a screen reader. */
export function Mark({ state }: { state: MarkState }) {
  const { t } = useI18n();
  return (
    <span className={styles.mark}>
      <span aria-hidden="true" className={styles.sign}>{marks[state]}</span>
      <span style={visuallyHidden}>{t(`chat.details.state.${state}`)}</span>
    </span>
  );
}

/** How long something takes. While it goes on, it counts. */
export function Took({ from, to }: { from: number; to?: number }) {
  const duration = useDuration();
  const [now, setNow] = useState(() => Date.now());
  useInterval(() => setNow(Date.now()), to === undefined ? 1000 : null);
  return <span className={styles.took}>{duration(Math.max(0, (to ?? now) - from))}</span>;
}

/** One thing with a line under it. Pressing it opens it in the panel. */
export function Card({ state, title, detail, side, onOpen, children }: {
  state: MarkState;
  title: string;
  detail?: ReactNode;
  side?: ReactNode;
  onOpen?: () => void;
  /** Buttons and problems, below the part that opens. */
  children?: ReactNode;
}) {
  const inside = (
    <>
      <Mark state={state} />
      <CutText className={styles.name}>{title}</CutText>
      {side}
      {detail && <span className={styles.detail}>{detail}</span>}
    </>
  );
  return (
    <div className={styles.card}>
      {onOpen
        ? <button type="button" className={styles.opens} onClick={onOpen}>{inside}</button>
        : <div className={styles.opens}>{inside}</div>}
      {children}
    </div>
  );
}

export const Buttons = ({ children }: { children: ReactNode }) => <div className={styles.buttons}>{children}</div>;

/** What did not work, in one sentence. The words of the program stand behind it. */
export function Trouble({ says, detail, onTryAgain }: { says: string; detail?: string; onTryAgain?: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className={styles.trouble}>
      <p>{says}</p>
      {detail && <Fold title={t('chat.details.technical')}><Raw text={detail} /></Fold>}
      {onTryAgain && <QuietButton size="small" onClick={onTryAgain}>{t('chat.talk.tryAgain')}</QuietButton>}
    </div>
  );
}

/** Says that something is still on its way, or why it does not come. */
export function Waiting({ copy: { value, problem, refused, status, reload } }: { copy: ServerCopy<unknown> }) {
  const { t } = useI18n();
  if (refused && isGone({ status })) return <Quiet>{t('chat.details.notThere')}</Quiet>;
  if (refused) return <Trouble says={t('chat.details.notRead')} detail={problem} onTryAgain={reload} />;
  if (problem) return <Trouble says={t('chat.details.notReadYet')} detail={problem} />;
  return value === undefined ? <Quiet>{t('chat.details.loading')}</Quiet> : null;
}

export function Quiet({ children }: { children: ReactNode }) {
  return <p className={styles.quiet}>{children}</p>;
}

/** What is inside is made only when somebody opens it. */
export function Fold({ title, startsOpen = false, children }: {
  title: ReactNode;
  startsOpen?: boolean;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(startsOpen);
  return (
    <details className={styles.fold} open={isOpen} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <ChevronRightRounded className={styles.chevron} />
        {title}
      </summary>
      {isOpen && <div className={styles.inside}>{children}</div>}
    </details>
  );
}

/** Raw data as the programs exchange it, with line breaks where it is JSON. */
export function Raw({ text, label }: { text: string; label?: string }) {
  return <pre className={styles.raw} aria-label={label} tabIndex={0}>{prettyJson(text)}</pre>;
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

const REACHED_BY_TAB = 'a[href], button:not(:disabled), summary, [tabindex="0"]';

/**
 * Shows more of something. While that comes the button waits without losing the keyboard, and when nothing is left the
 * keyboard goes on from what stood in front of it.
 */
export function MoreButton({ label, isBusy = false, onPress }: { label: string; isBusy?: boolean; onPress: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = button.current;
    return () => {
      if (!element || element !== document.activeElement) return;
      const inFront = [...element.closest('[role="tabpanel"], aside')?.querySelectorAll<HTMLElement>(REACHED_BY_TAB) ?? []]
        .findLast(other => other.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
      inFront?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <QuietButton
      ref={button}
      size="small"
      aria-disabled={isBusy}
      endIcon={isBusy ? <CircularProgress size={14} color="inherit" /> : undefined}
      onClick={isBusy ? undefined : onPress}
    >
      {label}
    </QuietButton>
  );
}

/** The way to older work, also while the server cannot bring it. */
export function EarlierWork({ label, earlier, until }: {
  label: string;
  earlier: Work['earlier'];
  until?: Parameters<Work['earlier']['read']>[0];
}) {
  const { t } = useI18n();
  return (
    <>
      {earlier.areThere && <MoreButton label={label} isBusy={earlier.isBusy} onPress={() => earlier.read(until)} />}
      {earlier.problem && (
        <Trouble says={t(earlier.isBusy ? 'chat.details.notReadYet' : 'chat.details.notDone')} detail={earlier.problem} />
      )}
    </>
  );
}

const ROWS_AT_ONCE = 20;

/** A list of any length: the first rows, and more of them when somebody wants to see them. */
export function LongList<Item>({ items, render, label }: {
  items: readonly Item[];
  render: (item: Item) => ReactNode;
  label?: string;
}) {
  const { t, formatNumber } = useI18n();
  const [shown, setShown] = useState(ROWS_AT_ONCE);
  const hidden = items.length - shown;
  return (
    <>
      <ul className={styles.list} aria-label={label}>{items.slice(0, shown).map(render)}</ul>
      {hidden > 0 && (
        <MoreButton
          label={t('chat.details.showMore', { count: formatNumber(hidden) })}
          onPress={() => setShown(count => count + Math.max(ROWS_AT_ONCE, count))}
        />
      )}
    </>
  );
}
