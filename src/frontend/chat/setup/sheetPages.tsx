'use client';

import { createContext, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { Typography } from '@mui/material';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { OnTop } from '@/frontend/hooks/useOnTop';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Situation } from './useDoing';
import styles from './Setup.module.css';

/** A sheet that opens at a place. While it closes, it still shows what stood there. */
export function SheetAt<Place extends string>({ at, title, onClose, children }: {
  /** Closed when missing. */
  at: Place | undefined;
  title: string;
  onClose: () => void;
  children: (place: Place) => ReactNode;
}) {
  const [place, setPlace] = useState(at);
  if (at !== undefined && at !== place) setPlace(at);
  return (
    <Sheet open={at !== undefined} title={title} onClose={onClose}>
      {place !== undefined && <Situation key={place} value={at ?? ''}>{children(place)}</Situation>}
    </Sheet>
  );
}

interface Left {
  opener: Element | null;
  scrolled: number;
}

const scrollerOf = (frame: HTMLElement | null) => frame?.parentElement;

/**
 * Pages inside one sheet, instead of a dialog on a dialog. A page that is left stays as it was, so going back finds the
 * same place, the same words and the same button.
 */
export function useSheetPages<Page>(first: readonly Page[]) {
  const [pages, setPages] = useState(first);
  const frame = useRef<HTMLDivElement>(null);
  const depth = pages.length;
  const shown = useRef(depth);
  /** By the depth of the page that was left. One the sheet did not begin with has none. */
  const left = useRef<Record<number, Left>>({});

  const open = useCallback((page: Page) => {
    left.current[shown.current] = { opener: document.activeElement, scrolled: scrollerOf(frame.current)?.scrollTop ?? 0 };
    setPages(opened => [...opened, page]);
  }, []);
  const back = useCallback((count = 1) => setPages(opened => opened.slice(0, Math.max(opened.length - count, 1))), []);

  useLayoutEffect(() => {
    if (depth === shown.current) return;
    const place = depth > shown.current ? undefined : left.current[depth];
    shown.current = depth;
    scrollerOf(frame.current)?.scrollTo?.({ top: place?.scrolled ?? 0 });
    const target = place?.opener ?? frame.current?.querySelector('[data-page]:not([hidden]) button');
    if (target instanceof HTMLElement) target.focus();
  }, [depth]);

  return { pages, page: pages[depth - 1], open, back, frame };
}

/** False for a page that waits under another one. */
export const IsPageOnTop = createContext(true);

export function SheetPages<Page>({ of: { pages, back, frame }, titleOf, above, children }: {
  of: ReturnType<typeof useSheetPages<Page>>;
  titleOf: (page: Page) => string;
  /** Stays in view on every page, also while it is scrolled. */
  above?: ReactNode;
  children: (page: Page) => ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div ref={frame}>
      {above && <div className={styles.above}>{above}</div>}
      {pages.map((page, depth) => (
        <div key={depth} data-page role="group" aria-label={titleOf(page)} hidden={depth !== pages.length - 1}>
          {depth > 0 && <OnTop close={() => back()} />}
          {depth > 0 && (
            <div className={styles.pageHead}>
              <QuietButton startIcon={<ArrowBackRounded />} onClick={() => back()}>{t('ui.back')}</QuietButton>
              <Typography component="h3" className={styles.label}>{titleOf(page)}</Typography>
            </div>
          )}
          <IsPageOnTop value={depth === pages.length - 1}>{children(page)}</IsPageOnTop>
        </div>
      ))}
    </div>
  );
}
