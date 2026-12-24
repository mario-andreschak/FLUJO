"use client";

import React from 'react';
import Link from 'next/link';
import { Box, ListItemButton, Stack, Typography } from '@mui/material';

interface ItemRowContent {
  primary: React.ReactNode;
  secondary?: React.ReactNode;
  leading?: React.ReactNode;
  /** Stands beside the clickable part, so it may hold buttons, a menu or a switch of its own. */
  trailing?: React.ReactNode;
  selected?: boolean;
}

/** With neither, nothing opens: the row is text, with its buttons in `trailing`. */
export type ItemRowProps = ItemRowContent & (
  | { href?: string; onSelect?: never }
  | { href?: never; onSelect?: () => void }
);

export default function ItemRow({ primary, secondary, leading, trailing, selected = false, onSelect, href }: ItemRowProps) {
  const opens = Boolean(href || onSelect);
  const text = (
    <>
      {leading ? <Box sx={{ display: 'flex', flexShrink: 0 }}>{leading}</Box> : null}
      <Box sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
        <Typography component="div">{primary}</Typography>
        {secondary ? <Typography component="div" variant="body2" color="textSecondary">{secondary}</Typography> : null}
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
          {...(href ? { component: Link, href } : { component: 'button', type: 'button', onClick: onSelect })}
          aria-current={selected ? 'true' : undefined}
          sx={{ minWidth: 0, gap: 1, textAlign: 'left', '&, &:hover': { bgcolor: 'transparent' } }}
        >
          {text}
        </ListItemButton>
      ) : (
        <Box sx={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, gap: 1, minHeight: 32, py: 0.5, px: 1 }}>{text}</Box>
      )}
      {trailing ? <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, pr: 1 }}>{trailing}</Box> : null}
    </Stack>
  );
}
