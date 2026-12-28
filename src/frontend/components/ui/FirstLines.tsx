'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';

/** The beginning of a text of any length, and all of it when the person asks for it. */
export default function FirstLines({ lines, children }: { lines: number; children: ReactNode }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [goesOn, setGoesOn] = useState(false);
  const [isWhole, setWhole] = useState(false);

  useEffect(() => {
    const element = box.current;
    if (!element || isWhole || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setGoesOn(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    observer.observe(element.firstElementChild!);
    return () => observer.disconnect();
  }, [isWhole]);

  return (
    <>
      <Box ref={box} sx={isWhole ? undefined : { maxHeight: `${lines}lh`, overflow: 'hidden', ...(goesOn && { maskImage: 'linear-gradient(#000 calc(100% - 1.5lh), transparent)' }) }}><div>{children}</div></Box>
      {goesOn && !isWhole && <QuietButton size="small" sx={{ alignSelf: 'flex-start', justifySelf: 'start', ml: -1.25 }} onClick={() => setWhole(true)}>{t('ui.showWhole')}</QuietButton>}
    </>
  );
}
