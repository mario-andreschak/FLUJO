"use client";

import React, { useLayoutEffect, useRef } from 'react';
import { Box } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';

/** For what only makes sense beside the details, such as the look of the open row. */
export const SIDE_BY_SIDE = '@container (min-width: 640px)';
const ONE_AT_A_TIME = '@container not (min-width: 640px)';
const BELOW_THE_TOP = 'calc(var(--page-top) + 12px)';
/** Leaves 12 px above it and the margin at the end of a page, so its title is seen also when the page is scrolled to its end. */
const WITHIN_THE_WINDOW = 'calc(var(--page-height) - 44px)';

export interface ListAndDetailsProps {
  list: React.ReactNode;
  /** With a `key` for each item, so another one starts at its top. */
  details: React.ReactNode;
  detailsOpen: boolean;
  /** The details show an item nobody chose, such as the first one: only beside the list, never instead of it. */
  suggested?: boolean;
  /** The details are where the work happens, so they get the room and the list stays narrow. */
  wideDetails?: boolean;
  onBack: () => void;
}

const isHidden = (element: HTMLElement) => getComputedStyle(element).display === 'none';

export default function ListAndDetails({ list, details, detailsOpen, suggested = false, wideDetails = false, onBack }: ListAndDetailsProps) {
  const { t } = useI18n();
  const listPane = useRef<HTMLDivElement>(null);
  const detailsPane = useRef<HTMLDivElement>(null);
  const lastRow = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(detailsOpen);
  const shown = React.isValidElement(details) ? details.key : null;

  useLayoutEffect(() => {
    if (wasOpen.current === detailsOpen) return;
    wasOpen.current = detailsOpen;
    if (detailsOpen) {
      const pane = detailsPane.current;
      if (!pane || !listPane.current || !isHidden(listPane.current)) return;
      if (!pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
      return;
    }
    const focused = document.activeElement;
    if (focused !== document.body && !detailsPane.current?.contains(focused)) return;
    const row = lastRow.current?.isConnected ? lastRow.current : listPane.current?.querySelector<HTMLElement>('[aria-current="true"]');
    (row ?? listPane.current)?.focus();
  }, [detailsOpen]);

  useLayoutEffect(() => {
    const pane = detailsPane.current;
    if (!detailsOpen || !pane || !listPane.current || !isHidden(listPane.current)) return;
    if (pane.getBoundingClientRect().top < 0) pane.scrollIntoView({ block: 'start' });
  }, [detailsOpen, shown]);

  return (
    <Box sx={{ containerType: 'inline-size', minWidth: 0 }}>
      <Box
        sx={{
          display: 'grid',
          minWidth: 0,
          [SIDE_BY_SIDE]: detailsOpen || suggested ? { gridTemplateColumns: wideDetails ? 'minmax(240px, 1fr) minmax(0, 2fr)' : 'minmax(240px, 1fr) minmax(0, 420px)' } : {},
        }}
      >
        <Box
          ref={listPane}
          tabIndex={-1}
          onFocus={(event) => {
            if (event.target !== listPane.current) lastRow.current = event.target;
          }}
          sx={{
            minWidth: 0,
            display: detailsOpen ? 'none' : 'block',
            [SIDE_BY_SIDE]: { display: 'block' },
            ...(suggested && !detailsOpen ? { [ONE_AT_A_TIME]: { '& :has(> [aria-current="true"])': { bgcolor: 'transparent' } } } : {}),
          }}
        >
          {list}
        </Box>
        <Box
          ref={detailsPane}
          tabIndex={-1}
          sx={{
            minWidth: 0,
            scrollMarginTop: '12px',
            display: detailsOpen ? 'block' : 'none',
            [SIDE_BY_SIDE]: {
              display: detailsOpen || suggested ? 'block' : 'none',
              ml: 2,
              pl: 3,
              borderLeft: 1,
              borderColor: 'divider',
            },
          }}
        >
          <Box sx={{ mb: 1, [SIDE_BY_SIDE]: { display: 'none' } }}>
            <QuietButton startIcon={<ArrowBackRounded />} onClick={onBack}>{t('ui.back')}</QuietButton>
          </Box>
          <Box key={shown} sx={{ [SIDE_BY_SIDE]: { position: 'sticky', top: BELOW_THE_TOP, maxHeight: WITHIN_THE_WINDOW, overflowY: 'auto', mx: -1.5, px: 1.5 } }}>
            {details}
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
