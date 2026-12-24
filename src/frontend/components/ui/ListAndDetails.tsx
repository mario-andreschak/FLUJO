"use client";

import React, { useLayoutEffect, useRef } from 'react';
import { Box } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';

const SIDE_BY_SIDE = '@container (min-width: 640px)';

export interface ListAndDetailsProps {
  list: React.ReactNode;
  details: React.ReactNode;
  detailsOpen: boolean;
  onBack: () => void;
}

const isHidden = (element: HTMLElement) => getComputedStyle(element).display === 'none';

export default function ListAndDetails({ list, details, detailsOpen, onBack }: ListAndDetailsProps) {
  const { t } = useI18n();
  const listPane = useRef<HTMLDivElement>(null);
  const detailsPane = useRef<HTMLDivElement>(null);
  const lastRow = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(detailsOpen);

  useLayoutEffect(() => {
    if (wasOpen.current === detailsOpen) return;
    wasOpen.current = detailsOpen;
    if (detailsOpen) {
      if (listPane.current && isHidden(listPane.current)) detailsPane.current?.focus();
      return;
    }
    const focused = document.activeElement;
    if (focused !== document.body && !detailsPane.current?.contains(focused)) return;
    (lastRow.current?.isConnected ? lastRow.current : listPane.current)?.focus();
  }, [detailsOpen]);

  return (
    <Box sx={{ containerType: 'inline-size', minWidth: 0 }}>
      <Box
        sx={{
          display: 'grid',
          minWidth: 0,
          [SIDE_BY_SIDE]: detailsOpen ? { gridTemplateColumns: 'minmax(240px, 1fr) minmax(0, 420px)' } : {},
        }}
      >
        <Box
          ref={listPane}
          tabIndex={-1}
          onFocus={(event) => {
            if (event.target !== listPane.current) lastRow.current = event.target;
          }}
          sx={{ minWidth: 0, display: detailsOpen ? 'none' : 'block', [SIDE_BY_SIDE]: { display: 'block' } }}
        >
          {list}
        </Box>
        <Box
          ref={detailsPane}
          tabIndex={-1}
          sx={{
            minWidth: 0,
            display: detailsOpen ? 'block' : 'none',
            [SIDE_BY_SIDE]: { ml: 2, pl: 3, borderLeft: 1, borderColor: 'divider' },
          }}
        >
          <Box sx={{ mb: 1, [SIDE_BY_SIDE]: { display: 'none' } }}>
            <QuietButton startIcon={<ArrowBackRounded />} onClick={onBack}>{t('ui.back')}</QuietButton>
          </Box>
          {details}
        </Box>
      </Box>
    </Box>
  );
}
