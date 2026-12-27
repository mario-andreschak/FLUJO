"use client";

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import WhyNotRead from '@/frontend/components/shared/WhyNotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';

interface WhenReadProps<Answer> {
  from: Pick<Reading<Answer>, 'value' | 'failure'>;
  /** What takes a while. */
  waiting?: string;
  /**
   * What most people get. Until the answer is here its place is kept by it, so nothing below moves. Only names are
   * seen of it: headings, the labels of settings, the terms of a list, and what is marked `data-known`, but nothing
   * marked `data-value`. `null` where no two answers take the same room.
   */
  usually: Answer | null;
  children: (value: Answer) => React.ReactNode;
}

const NAMES_ONLY = {
  visibility: 'hidden',
  '& :is(h3, dt, [data-known])': { visibility: 'visible' },
  '& [data-value]': { visibility: 'hidden' },
};

function KeptRoom({ children }: { children: React.ReactNode }) {
  const room = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const next = room.current?.getBoundingClientRect().height ?? 0;
    if (next > height) setHeight(next);
  });
  return <Box ref={room} data-keeps-reading-room sx={{ minHeight: height || undefined }}>{children}</Box>;
}

/** Shows what was read, that it is on its way, or in one sentence why it is not there. */
export default function WhenRead<Answer>({ from: { value, failure }, waiting, usually, children }: WhenReadProps<Answer>) {
  const { t } = useI18n();
  if (value !== undefined) {
    const shown = children(value);
    return usually === null ? shown : <KeptRoom>{shown}</KeptRoom>;
  }
  const isComing = !failure || mayWorkLater(failure);
  const place = usually !== null && isComing && <Box key="place" inert sx={NAMES_ONLY}>{children(usually)}</Box>;
  let shown: React.ReactNode;
  if (failure) {
    shown = (
      <>
        <Box role="alert" sx={{ color: 'text.secondary' }}><WhyNotRead cause={failure} /></Box>
        {place}
      </>
    );
  } else {
    const says = waiting ?? t('common.loading');
    shown = place ? <><Box role="status" sx={visuallyHidden}>{says}</Box>{place}</> : <Typography role="status" color="textSecondary">{says}</Typography>;
  }
  return place ? <KeptRoom>{shown}</KeptRoom> : shown;
}
