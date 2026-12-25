'use client';

import type { ReactNode } from 'react';
import { Stack } from '@mui/material';

/** The last row of a sheet: the main button at its end. */
export default function SheetButtons({ children }: { children: ReactNode }) {
  return <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', pt: 1 }}>{children}</Stack>;
}
