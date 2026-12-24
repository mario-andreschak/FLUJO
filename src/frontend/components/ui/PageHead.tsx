"use client";

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';

export interface PageHeadProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
}

export default function PageHead({ title, description, action }: PageHeadProps) {
  return (
    <Box component="header" sx={{ mb: 3 }}>
      <Stack
        direction="column"
        spacing={2}
        sx={(theme) => ({
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          [theme.breakpoints.up('sm')]: { flexDirection: 'row' },
        })}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography component="h1" variant="h1">
            {title}
          </Typography>
          {description ? (
            <Typography color="text.secondary" sx={{ mt: 0.5 }}>
              {description}
            </Typography>
          ) : null}
        </Box>
        {action ? (
          <Box
            data-testid="page-head-actions"
            sx={(theme) => ({
              width: '100%',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 1,
              justifyContent: 'flex-start',
              flexShrink: 0,
              [theme.breakpoints.up('sm')]: {
                width: 'auto',
                justifyContent: 'flex-end',
              },
            })}
          >
            {action}
          </Box>
        ) : null}
      </Stack>
    </Box>
  );
}
