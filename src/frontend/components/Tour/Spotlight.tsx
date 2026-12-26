"use client";

import React from 'react';
import { createPortal } from 'react-dom';
import { Box } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { useOpenSheet } from '@/frontend/components/ui/toastPlace';
import { SPOTLIGHT_PADDING, type Rect } from './cardPlacement';

const dimmed = (theme: Theme) => alpha(theme.palette.common.black, 0.55);

/** The page behind the tour, dimmed except for the one thing the tour talks about. Without one everything is dimmed. */
export default function Spotlight({ rect, children }: { rect: Rect | null; children: React.ReactNode }) {
  const sheet = useOpenSheet();
  return createPortal((
    // eslint-disable-next-line flujo/no-floating-over-content -- the tour points at things on the page, so it stands over them for as long as the person takes it
    <Box sx={{ position: 'fixed', inset: 0, overflow: 'hidden', zIndex: (theme) => theme.zIndex.modal + 200, pointerEvents: 'none' }}>
      <Box
        sx={{
          position: 'absolute',
          ...(rect ? {
            outline: '200vmax solid',
            outlineColor: dimmed,
            top: rect.top - SPOTLIGHT_PADDING,
            left: rect.left - SPOTLIGHT_PADDING,
            width: rect.width + SPOTLIGHT_PADDING * 2,
            height: rect.height + SPOTLIGHT_PADDING * 2,
            border: 2,
            borderColor: 'primary.main',
            borderRadius: 2,
            transition: 'all 180ms ease',
          } : { inset: 0, bgcolor: dimmed, pointerEvents: 'auto' }),
        }}
      />
      {children}
    </Box>
  ), sheet ?? document.body);
}
