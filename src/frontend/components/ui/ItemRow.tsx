"use client";

import React from 'react';
import Link from 'next/link';
import { Box, ListItemButton, Stack, Typography } from '@mui/material';

/** With neither an address nor `onSelect`, nothing opens: the row is text, with its buttons in `trailing`. */
export interface ItemRowProps {
  primary: React.ReactNode;
  secondary?: React.ReactNode;
  leading?: React.ReactNode;
  /** A row of a page has more air than one in a side list or a sheet. */
  roomy?: boolean;
  /** A state at the end of the clickable part. It goes below the name when there is no room beside it. */
  state?: React.ReactNode;
  /** Stands beside the clickable part, so it may hold buttons, a menu or a switch of its own. */
  trailing?: React.ReactNode;
  selected?: boolean;
  href?: string;
  /** With an address as well, a plain click selects and the address is for a new tab. */
  onSelect?: () => void;
}

const linkTo = (href: string, onSelect: (() => void) | undefined) => ({
  component: Link,
  href,
  onClick: onSelect && ((event: React.MouseEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    onSelect();
  }),
});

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
          {...(href ? linkTo(href, onSelect) : { component: 'button', type: 'button', onClick: onSelect })}
          aria-current={selected ? 'true' : undefined}
          sx={{ minWidth: 0, gap: roomy ? 1.5 : 1, ...(roomy ? { p: 1.5 } : {}), textAlign: 'left', '&, &:hover': { bgcolor: 'transparent' } }}
        >
          {text}
        </ListItemButton>
      ) : (
        <Box sx={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, gap: 1, minHeight: 32, py: 0.5, px: 1 }}>{text}</Box>
      )}
      {trailing ? <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, pr: roomy ? 1.5 : 1 }}>{trailing}</Box> : null}
    </Stack>
  );
}
