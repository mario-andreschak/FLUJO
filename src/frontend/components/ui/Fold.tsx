"use client";

import React, { useId } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Box, Collapse } from '@mui/material';
import QuietButton from './QuietButton';

export interface FoldProps {
  title: React.ReactNode;
  open: boolean;
  onToggle: (open: boolean) => void;
  /** Made when the fold opens, not before. */
  children: React.ReactNode;
}

/** What most people never need, one click away. */
export default function Fold({ title, open, onToggle, children }: FoldProps) {
  const regionId = useId();
  return (
    <Box sx={{ minWidth: 0 }}>
      <QuietButton
        aria-expanded={open}
        aria-controls={regionId}
        startIcon={<ChevronRightRounded sx={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 150ms' }} />}
        onClick={() => onToggle(!open)}
        sx={{ textAlign: 'left', color: 'text.secondary', fontWeight: 'fontWeightRegular', pl: 0.5 }}
      >
        {title}
      </QuietButton>
      <Collapse in={open} id={regionId} timeout={150} unmountOnExit>{children}</Collapse>
    </Box>
  );
}
