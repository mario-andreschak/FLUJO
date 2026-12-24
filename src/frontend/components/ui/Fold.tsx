"use client";

import React, { useId, useState } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Box } from '@mui/material';
import QuietButton from './QuietButton';

export interface FoldProps {
  title: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}

/** One line that opens in place, for what most people do not need. Its content is made when it opens. */
export default function Fold({ title, children, defaultOpen = false }: FoldProps) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Box sx={{ minWidth: 0 }}>
      <QuietButton
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
        startIcon={<ChevronRightRounded sx={{ transform: open ? 'rotate(90deg)' : undefined }} />}
        sx={{ ml: -1, px: 1, textAlign: 'left', justifyContent: 'flex-start' }}
      >
        {title}
      </QuietButton>
      {open ? <Box id={id} sx={{ minWidth: 0, pt: 1, pb: 1 }}>{children}</Box> : null}
    </Box>
  );
}
