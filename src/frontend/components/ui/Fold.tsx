"use client";

import React, { useId, useState } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Box } from '@mui/material';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import QuietButton from './QuietButton';

export type FoldProps = {
  title: React.ReactNode;
  children: React.ReactNode;
} & (
  /** `defaultOpen` opens it at the start, and later when it becomes true. */
  | { defaultOpen?: boolean; open?: never; onToggle?: never }
  /** For a page that remembers it, or opens it itself. */
  | { defaultOpen?: never; open: boolean; onToggle: (open: boolean) => void }
);

/** One line that opens in place, for what most people do not need. Its content is made when it opens. */
export default function Fold({ title, children, defaultOpen = false, open: openFromPage, onToggle }: FoldProps) {
  const id = useId();
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  useResetOnChange(defaultOpen, (isWanted) => { if (isWanted) setOwnOpen(true); });
  const open = openFromPage ?? ownOpen;
  const toggle = onToggle ?? setOwnOpen;
  return (
    <Box sx={{ minWidth: 0 }}>
      <QuietButton
        data-known
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => toggle(!open)}
        startIcon={<ChevronRightRounded sx={{ transform: open ? 'rotate(90deg)' : undefined }} />}
        sx={{ ml: -1, px: 1, textAlign: 'left', justifyContent: 'flex-start', color: 'text.secondary', fontWeight: 'fontWeightRegular' }}
      >
        {title}
      </QuietButton>
      {open ? <Box id={id} sx={{ minWidth: 0, pt: 1, pb: 1 }}>{children}</Box> : null}
    </Box>
  );
}
