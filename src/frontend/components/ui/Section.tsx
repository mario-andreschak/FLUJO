"use client";

import React, { useId } from 'react';
import { Box, Typography } from '@mui/material';

export interface SectionProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Quiet: the main button of a page stands in its head. */
  action?: React.ReactNode;
  /** The part of an address that leads here, as in `#apps`. */
  anchor?: string;
  children: React.ReactNode;
}

/** A named part of a page. It has no frame of its own, so what is in it may have one. The words of its rows begin under its title. */
export default function Section({ title, description, action, anchor, children }: SectionProps) {
  const id = useId();
  return (
    <Box
      component="section"
      id={anchor}
      tabIndex={anchor ? -1 : undefined}
      aria-labelledby={id}
      sx={{
        minWidth: 0,
        scrollMarginTop: '16px',
        '&:focus': { outline: 'none' },
        '& > [data-rows]': { mx: -1 },
        '& > [data-rows] + .MuiButton-text': { ml: -1.5 },
      }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 0.5, minHeight: 36 }}>
        <Typography id={id} component="h2" variant="h2" sx={{ minWidth: 0, flex: '1 1 200px', overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        {action ? <Box sx={{ mx: -1.5 }}>{action}</Box> : null}
      </Box>
      {description ? <Typography color="textSecondary" sx={{ mb: 1 }}>{description}</Typography> : null}
      {children}
    </Box>
  );
}
