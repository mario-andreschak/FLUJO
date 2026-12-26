"use client";

import React from 'react';
import { Stack, Typography } from '@mui/material';

export interface EmptyStateProps {
  title: React.ReactNode;
  action: React.ReactNode;
  description?: React.ReactNode;
  example?: React.ReactNode;
  wholePage?: boolean;
}

export default function EmptyState({ title, action, description, example, wholePage = false }: EmptyStateProps) {
  return (
    <Stack spacing={1.5} sx={{ alignItems: 'center', py: 6, px: 2, textAlign: 'center' }}>
      <Typography component={wholePage ? 'h1' : 'h2'} variant="h2">
        {title}
      </Typography>
      {description ? <Typography component="div" color="textSecondary">{description}</Typography> : null}
      {example ? <Typography component="div" variant="body2" color="textSecondary">{example}</Typography> : null}
      {action}
    </Stack>
  );
}
