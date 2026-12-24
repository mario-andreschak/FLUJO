"use client";

import React, { useId, useState } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Box, Collapse } from '@mui/material';
import QuietButton from './QuietButton';

export type FoldProps = {
  title: React.ReactNode;
  children: React.ReactNode;
} & (
  | { open: boolean; onToggle: (open: boolean) => void; defaultOpen?: never }
  | { open?: never; onToggle?: never; defaultOpen?: boolean }
);

/** One line that opens in place, for what most people do not need. Its content is made when it opens. */
export default function Fold({ title, children, defaultOpen = false, open: chosen, onToggle }: FoldProps) {
  const id = useId();
  const [own, setOwn] = useState(defaultOpen);
  const open = chosen ?? own;
  return (
    <Box sx={{ minWidth: 0 }}>
      <QuietButton
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (onToggle ?? setOwn)(!open)}
        startIcon={<ChevronRightRounded sx={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 150ms' }} />}
        sx={{ ml: -1, px: 1, textAlign: 'left', justifyContent: 'flex-start', color: 'text.secondary', fontWeight: 'fontWeightRegular' }}
      >
        {title}
      </QuietButton>
      <Collapse in={open} timeout={150} unmountOnExit>
        <Box id={id} sx={{ minWidth: 0, py: 1 }}>{children}</Box>
      </Collapse>
    </Box>
  );
}
