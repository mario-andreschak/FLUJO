"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';

export interface PageHeadProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  /** Before the title, for example a way back. */
  leading?: React.ReactNode;
  /** After the title, for example a state. */
  badge?: React.ReactNode;
  /** One low bar for pages that need the height: smaller title, no description. */
  compact?: boolean;
}

export default function PageHead({ title, description, action, leading, badge, compact = false }: PageHeadProps) {
  return (
    <Box
      component="header"
      sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: 3, rowGap: 1.5 }}
    >
      <Box sx={{ minWidth: 0, flex: '1 1 260px' }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minHeight: 36 }}>
          {leading}
          <Typography component="h1" variant={compact ? 'h3' : 'h1'} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {title}
          </Typography>
          {badge}
        </Box>
        {description && !compact ? (
          <Typography color="textSecondary" sx={{ mt: 0.5, maxWidth: 720 }}>
            {description}
          </Typography>
        ) : null}
      </Box>
      {action ? (
        <Box sx={{ minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          {action}
        </Box>
      ) : null}
    </Box>
  );
}
