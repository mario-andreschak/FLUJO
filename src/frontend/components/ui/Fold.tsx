"use client";

import React, { useId, useState } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Box } from '@mui/material';
import QuietButton from './QuietButton';

export type FoldProps = {
  title: React.ReactNode;
  children: React.ReactNode;
} & (
  | { defaultOpen?: boolean; open?: never; onToggle?: never }
  /** For what else opens it, such as an address. */
  | { defaultOpen?: never; open: boolean; onToggle: (open: boolean) => void }
);

/** One line that opens in place, for what most people do not need. Its content is made when it opens. */
export default function Fold({ title, children, defaultOpen = false, open: openFromOutside, onToggle }: FoldProps) {
  const id = useId();
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = openFromOutside ?? ownOpen;
  return (
    <Box sx={{ minWidth: 0 }}>
      <QuietButton
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (onToggle ?? setOwnOpen)(!open)}
        startIcon={<ChevronRightRounded sx={{ transform: open ? 'rotate(90deg)' : undefined }} />}
        sx={{ ml: -1, px: 1, textAlign: 'left', justifyContent: 'flex-start' }}
      >
        {title}
      </QuietButton>
      {open ? <Box id={id} sx={{ minWidth: 0, pt: 1, pb: 1 }}>{children}</Box> : null}
    </Box>
  );
}
