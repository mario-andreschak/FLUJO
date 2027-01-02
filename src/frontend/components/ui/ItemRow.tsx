"use client";

import React, { createContext, useContext } from 'react';
import Link from 'next/link';
import { Box, ListItemButton, Stack, Typography } from '@mui/material';
import CutText from './CutText';
import Tick from './Tick';

/** Set by a list where several can be chosen: a click with Ctrl, Command or Shift chooses there instead of opening a new tab. */
export const PickRow = createContext<((how: 'toggle' | 'range') => void) | undefined>(undefined);

const NAME_WIDTH = 180;
const GAP = 16;

/** Wide enough for the name and a state of half the row side by side. Below the name the state starts where the name does. */
const STATE_AT_THE_END = `@container (min-width: ${2 * (NAME_WIDTH + GAP)}px)`;

const TOO_NARROW_FOR_A_REPAIR = '@container (max-width: 480px)';

interface ItemRowContent {
  /** A text takes two lines at most. */
  primary: React.ReactNode;
  secondary?: React.ReactNode;
  /** Keeps this many lines ready for facts that are still being read. */
  secondaryLines?: number;
  leading?: React.ReactNode;
  /** A row of a page has more air than one in a side list or a sheet. */
  roomy?: boolean;
  /** A state at the end of the clickable part. It goes below the name when there is no room beside it. */
  state?: React.ReactNode;
  /** Stands beside the clickable part, so it may hold buttons, a menu or a switch of its own. */
  trailing?: React.ReactNode;
  /** What is wrong, with the button that repairs it. It goes below the name when there is no room beside it. */
  repair?: React.ReactNode;
  selected?: boolean;
  /** Set while several can be chosen: the row itself is the checkbox, and its box is drawn in place of `leading`. */
  checked?: boolean;
}

/**
 * With both, a plain click selects and the address is for a new tab, so nothing is fetched ahead for it.
 * With neither, nothing opens: the row is text, with its buttons in `trailing`.
 */
export type ItemRowProps = ItemRowContent & { href?: string; onSelect?: () => void };

export default function ItemRow({ primary, secondary, secondaryLines, leading, state, trailing, repair, roomy = false, selected = false, checked, onSelect, href }: ItemRowProps) {
  const pick = useContext(PickRow);
  const onClick = (event: React.MouseEvent) => {
    const how = event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : undefined;
    if (how && pick) {
      event.preventDefault();
      pick(how);
    } else if (!how || !href) {
      event.preventDefault();
      onSelect?.();
    }
  };
  const opens = Boolean(href || onSelect);
  const gap = roomy ? 1.5 : 1;
  const first = checked === undefined ? leading : <Tick isChosen={checked} isSmall={!roomy} sx={{ m: roomy ? 0.75 : 0.5 }} />;
  const text = (
    <>
      {first ? <Box sx={{ display: 'flex', flexShrink: 0 }}>{first}</Box> : null}
      <Box sx={{ containerType: 'inline-size', minWidth: 0, flex: 1 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: `${GAP}px`, rowGap: 0.5, [STATE_AT_THE_END]: { '& > :where(:not([data-row-text]))': { maxWidth: '50%', textAlign: 'right' } } }}>
          <Box data-row-text sx={{ minWidth: 0, flex: `1 1 ${NAME_WIDTH}px`, overflowWrap: 'anywhere' }}>
            {typeof primary === 'string' ? <CutText component="div" lines={2}>{primary}</CutText> : <Typography component="div">{primary}</Typography>}
            {secondary || secondaryLines ? (
              <Typography
                component="div"
                variant="body2"
                color="textSecondary"
                data-row-secondary
                sx={{ minHeight: secondaryLines ? `${(secondaryLines * 1.43).toFixed(2)}em` : undefined }}
              >
                {secondary}
              </Typography>
            ) : null}
          </Box>
          {state}
        </Box>
      </Box>
    </>
  );
  const row = (
    <Stack
      direction="row"
      sx={{
        ...(repair ? { [TOO_NARROW_FOR_A_REPAIR]: { flexWrap: 'wrap' } } : {}),
        alignItems: 'center',
        minWidth: 0,
        borderRadius: 1,
        bgcolor: selected ? 'action.selected' : undefined,
        '&:hover': { bgcolor: selected ? 'action.selected' : opens ? 'action.hover' : undefined },
      }}
    >
      {opens ? (
        <ListItemButton
          {...(href ? { component: Link, href, prefetch: onSelect ? false : undefined, onClick: onSelect && onClick } : { component: 'button', type: 'button', onClick })}
          {...(checked === undefined ? { 'aria-current': selected ? 'true' : undefined } : { role: 'checkbox', 'aria-checked': checked })}
          sx={{ minWidth: 0, gap, ...(roomy ? { p: 1.5 } : {}), textAlign: 'left', '&, &:hover': { bgcolor: 'transparent' } }}
        >
          {text}
        </ListItemButton>
      ) : (
        <Box sx={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, gap, minHeight: 32, py: roomy ? 1.5 : 0.5, px: gap }}>{text}</Box>
      )}
      {trailing ? <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, pr: gap }}>{trailing}</Box> : null}
      {repair ? <Stack sx={{ flexShrink: 0, pr: gap, alignItems: 'flex-end', textAlign: 'right', [TOO_NARROW_FOR_A_REPAIR]: { width: '100%', pl: leading ? 7.5 : 0, pb: 1.5, mt: -1, alignItems: 'flex-start', textAlign: 'left' } }}>{repair}</Stack> : null}
    </Stack>
  );
  return repair ? <Box sx={{ containerType: 'inline-size' }}>{row}</Box> : row;
}
