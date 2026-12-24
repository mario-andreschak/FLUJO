"use client";

import React from 'react';
import { Box, ListItemButton, Stack, Typography } from '@mui/material';

export interface ItemRowProps {
  primary: React.ReactNode;
  secondary?: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  selected?: boolean;
  onSelect?: () => void;
  href?: string;
}

export default function ItemRow({
  primary,
  secondary,
  leading,
  trailing,
  selected = false,
  onSelect,
  href,
}: ItemRowProps) {
  return (
    <ListItemButton
      component={href ? 'a' : 'button'}
      href={href}
      selected={selected}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      sx={{ width: '100%', minWidth: 0 }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', width: '100%', minWidth: 0 }}>
        {leading ? <Box sx={{ display: 'flex', flexShrink: 0 }}>{leading}</Box> : null}
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography component="div">{primary}</Typography>
          {secondary ? (
            <Typography component="div" variant="body2" color="text.secondary">
              {secondary}
            </Typography>
          ) : null}
        </Box>
        {trailing ? <Box sx={{ display: 'flex', flexShrink: 0 }}>{trailing}</Box> : null}
      </Stack>
    </ListItemButton>
  );
}
