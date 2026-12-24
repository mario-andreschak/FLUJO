'use client';

import { useState, type ReactNode } from 'react';
import { Stack } from '@mui/material';
import { Fold } from '@/frontend/components/ui';

/** One folded part of an app. `wanted` opens it from outside. */
export default function Part({ title, wanted = false, onFold, children }: {
  title: string;
  wanted?: boolean;
  onFold?: () => void;
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Fold title={title} open={isOpen || wanted} onToggle={open => { setIsOpen(open); if (!open) onFold?.(); }}>
      <Stack spacing={2} sx={{ pt: 1, pb: 2 }}>{children}</Stack>
    </Fold>
  );
}
