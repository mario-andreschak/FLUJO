"use client";

import React, { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';
import Splitter from './Splitter';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';

/** For what only makes sense beside the details, such as the look of the open row. */
export const SIDE_BY_SIDE = '@container (min-width: 640px)';
const ONE_AT_A_TIME = '@container not (min-width: 640px)';
const BELOW_THE_TOP = 'calc(var(--page-top) + 12px)';
/** Leaves 12 px above it and the margin at the end of a page, so its title is seen also when the page is scrolled to its end. */
const WITHIN_THE_WINDOW = 'calc(var(--page-height) - 44px)';
const SCROLLS_BY_ITSELF = { position: 'sticky', top: BELOW_THE_TOP, maxHeight: WITHIN_THE_WINDOW, overflowY: 'auto', mx: -1.5, px: 1.5 };

const NARROWEST_LIST = 240;
/** The steps of an agent stand inside each other, and each level takes some of the width. */
const NARROWEST_STEPS = 300;
const NARROWEST_DETAILS = 300;

interface WayBack {
  button: React.ReactNode;
  /** Until the returned function is called, a head shows the button beside its name. */
  take: () => () => void;
}

const WayBackContext = createContext<WayBack | undefined>(undefined);

/** The button that leads back when details stand in place of their list, for a head that shows it beside its name. */
export function useWayBack(isWanted: boolean): React.ReactNode {
  const wayBack = useContext(WayBackContext);
  const take = isWanted ? wayBack?.take : undefined;
  useLayoutEffect(() => take?.(), [take]);
  return isWanted && wayBack?.button;
}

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
export const detailsInPlaceOf = (row: HTMLElement) => row.closest('[data-pane="list"]')?.parentElement?.querySelector<HTMLElement>(':scope > [data-pane="details"]');
const openRowOf = (list: HTMLElement) => list.querySelector<HTMLElement>('[aria-current="true"]');

function isInView(row: HTMLElement, pane: HTMLElement): boolean {
  const { top, bottom } = row.getBoundingClientRect();
  const { top: start, bottom: end } = pane.getBoundingClientRect();
  return bottom > Math.max(0, start) && top < Math.min(window.innerHeight, end);
}

export default function ListAndDetails({ list, details, detailsOpen, suggested = false, wideDetails = false, onBack }: ListAndDetailsProps) {
  const listPane = useRef<HTMLDivElement>(null);
  const detailsPane = useRef<HTMLDivElement>(null);
  const lastRow = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(detailsOpen);
  const seen = useRef<React.Key | null>(undefined);
  const scrollPlace = useRef(0);
  const [kept, keep] = useUiPreference<number | null>(wideDetails ? 'flujo-ui:details:width-wide' : 'flujo-ui:details:width', null);
  const [dragged, setDragged] = useState<number>();
  const width = dragged ?? kept;
  const usual = wideDetails ? 'minmax(0, 2fr)' : 'minmax(0, min(420px, 50%))';
  const listKeeps = wideDetails ? NARROWEST_STEPS : NARROWEST_LIST;
  const columns = `minmax(${listKeeps}px, 1fr) ${width ? `clamp(${NARROWEST_DETAILS}px, ${width}px, 100% - ${listKeeps}px)` : usual}`;
  const shown = React.isValidElement(details) ? details.key : null;
  const { t } = useI18n();
  const [heads, setHeads] = useState(0);
  const button = (
    <QuietButton startIcon={<ArrowBackRounded />} onClick={onBack} sx={{ flex: 'none', ml: -1, [SIDE_BY_SIDE]: { display: 'none' } }}>{t('ui.back')}</QuietButton>
  );
  const take = useCallback(() => {
    setHeads(count => count + 1);
    return () => setHeads(count => count - 1);
  }, []);

  // An item opened by its address can be far down in a long list. The list then scrolls to it by itself, and the page stays where it is.
  useLayoutEffect(() => {
    const pane = listPane.current;
    const row = pane && detailsOpen && openRowOf(pane);
    if (!row || seen.current === shown) return;
    lastRow.current = row;
    if (!isHidden(pane) && !isInView(row, pane)) {
      pane.dataset.scrolls = '';
      pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - (pane.clientHeight - row.offsetHeight) / 2;
    }
    seen.current = shown;
  }, [detailsOpen, shown]);

  useLayoutEffect(() => {
    if (wasOpen.current === detailsOpen) return;
    wasOpen.current = detailsOpen;
    if (detailsOpen) {
      const pane = detailsPane.current;
      if (!pane || !listPane.current || !isHidden(listPane.current)) return;
      scrollPlace.current = window.scrollY;
      if (!pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
      if (window.scrollY) window.scrollTo(0, 0);
      return;
    }
    const place = scrollPlace.current;
    scrollPlace.current = 0;
    const focused = document.activeElement;
    if (focused !== document.body && !detailsPane.current?.contains(focused)) return;
    const pane = listPane.current;
    const row = lastRow.current?.isConnected ? lastRow.current : pane && openRowOf(pane);
    (row || pane)?.focus({ preventScroll: true });
    if (place) window.scrollTo(0, place);
    if (row && pane && !isInView(row, pane)) row.scrollIntoView({ block: 'center' });
  }, [detailsOpen]);

  return (
    <Box data-details-open={detailsOpen || undefined} sx={{ containerType: 'inline-size', minWidth: 0 }}>
      <Box
        sx={{
          display: 'grid',
          minWidth: 0,
          [SIDE_BY_SIDE]: detailsOpen || suggested ? { gridTemplateColumns: columns } : {},
        }}
      >
        <Box
          ref={listPane}
          data-pane="list"
          tabIndex={-1}
          onFocus={(event) => {
            if (event.target !== listPane.current) lastRow.current = event.target;
          }}
          sx={{
            minWidth: 0,
            display: detailsOpen ? 'none' : 'block',
            [SIDE_BY_SIDE]: { display: 'block', '&[data-scrolls]': SCROLLS_BY_ITSELF },
            ...(suggested && !detailsOpen ? { [ONE_AT_A_TIME]: { '& :has(> [aria-current="true"])': { bgcolor: 'transparent' } } } : {}),
          }}
        >
          {list}
        </Box>
        <Box
          ref={detailsPane}
          data-pane="details"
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
              position: 'relative',
            },
          }}
        >
          <Box sx={{ display: 'none', [SIDE_BY_SIDE]: { display: 'contents' } }}>
            <Splitter narrowest={NARROWEST_DETAILS} keeps={listKeeps} onWidth={(next, isDone) => { setDragged(isDone ? undefined : next); if (isDone) keep(next ?? null); }} />
          </Box>
          <WayBackContext value={{ button, take }}>
            {heads === 0 && button}
            <Box key={shown} sx={{ '& section > div:empty': { m: 0 }, [SIDE_BY_SIDE]: SCROLLS_BY_ITSELF }}>
              {details}
            </Box>
          </WayBackContext>
        </Box>
      </Box>
    </Box>
  );
}
