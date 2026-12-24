"use client";

import React from 'react';
import Link from 'next/link';
import { Box, ListItemButton, Stack, Typography } from '@mui/material';

interface ItemRowContent {
  primary: React.ReactNode;
  secondary?: React.ReactNode;
  leading?: React.ReactNode;
  /** Goes below the text where the row is narrow. */
  state?: React.ReactNode;
  /** A sibling of the row's own button, so it may hold buttons. */
  trailing?: React.ReactNode;
  /** A row of a page has more air than one in a side list or a sheet. */
  roomy?: boolean;
  selected?: boolean;
}

/** With neither, nothing opens: the row is text, with its buttons in `trailing`. */
export type ItemRowProps = ItemRowContent & (
  /** With both, a plain click selects and the address is for a new tab. */
  | { href: string; onSelect?: () => void }
  | { href?: undefined; onSelect?: () => void }
);

export default function ItemRow({ primary, secondary, leading, state, trailing, roomy = false, selected = false, onSelect, href }: ItemRowProps) {
  const opens = Boolean(href || onSelect);
  const text = (
    <>
      {leading ? <Box sx={{ display: 'flex', flexShrink: 0 }}>{leading}</Box> : null}
      <Box sx={{ minWidth: 0, flex: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 0.5 }}>
        <Box sx={{ minWidth: 0, flex: '1 1 180px', overflowWrap: 'anywhere' }}>
          <Typography component="div">{primary}</Typography>
          {secondary ? <Typography component="div" variant="body2" color="textSecondary">{secondary}</Typography> : null}
        </Box>
        {state}
      </Box>
    </>
  );
  return (
    <Stack
      direction="row"
      sx={{
        alignItems: 'center',
        minWidth: 0,
        borderRadius: 1,
        bgcolor: selected ? 'action.selected' : undefined,
        '&:hover': { bgcolor: selected ? 'action.selected' : opens ? 'action.hover' : undefined },
      }}
    >
      {opens ? (
        <ListItemButton
          {...(href ? { component: Link, href, onClick: onSelect && ((event: React.MouseEvent) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            onSelect();
          }) } : { component: 'button', type: 'button', onClick: onSelect })}
          aria-current={selected ? 'true' : undefined}
          sx={{ minWidth: 0, gap: roomy ? 1.5 : 1, ...(roomy ? { p: 1.5 } : {}), textAlign: 'left', '&, &:hover': { bgcolor: 'transparent' } }}
        >
          {text}
        </ListItemButton>
      ) : (
        <Box sx={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, gap: 1, minHeight: 32, ...(roomy ? { p: 1.5 } : { py: 0.5, px: 1 }) }}>{text}</Box>
      )}
      {trailing ? <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, pr: roomy ? 1.5 : 1 }}>{trailing}</Box> : null}
    </Stack>
  );
}
