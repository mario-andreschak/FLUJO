'use client';

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './Setup.module.css';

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
  const left = useRef<Left[]>([]);

  const open = useCallback((page: Page) => {
    left.current.push({ opener: document.activeElement, scrolled: scrollerOf(frame.current)?.scrollTop ?? 0 });
    setPages(opened => [...opened, page]);
  }, []);
  const back = useCallback((count = 1) => setPages(opened => opened.slice(0, Math.max(opened.length - count, 1))), []);

  const depth = pages.length;
  const shown = useRef(depth);
  useLayoutEffect(() => {
    const goesDeeper = depth > shown.current;
    if (depth === shown.current) return;
    shown.current = depth;
    const place = goesDeeper ? undefined : left.current.splice(depth - 1)[0];
    scrollerOf(frame.current)?.scrollTo?.({ top: place?.scrolled ?? 0 });
    const target = place?.opener ?? frame.current?.querySelector('[data-page]:not([hidden]) button');
    if (target instanceof HTMLElement) target.focus();
  }, [depth]);

  return { pages, page: pages[depth - 1], open, back, frame };
}

export function SheetPages<Page>({ of: { pages, back, frame }, titleOf, children }: {
  of: ReturnType<typeof useSheetPages<Page>>;
  titleOf: (page: Page) => string;
  children: (page: Page) => ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div ref={frame}>
      {pages.map((page, depth) => (
        <div key={depth} data-page role="group" aria-label={titleOf(page)} hidden={depth !== pages.length - 1}>
          {depth > 0 && (
            <div className={styles.pageHead}>
              <QuietButton startIcon={<ArrowBackRounded />} onClick={() => back()}>{t('ui.back')}</QuietButton>
              <Typography component="h3" className={styles.label}>{titleOf(page)}</Typography>
            </div>
          )}
          {children(page)}
        </div>
      ))}
    </div>
  );
}
