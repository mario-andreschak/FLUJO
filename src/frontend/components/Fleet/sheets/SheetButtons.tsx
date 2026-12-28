'use client';

import type { ReactNode } from 'react';
import { SheetFooter } from '@/frontend/components/ui';

/** The last row of a sheet: the main button at its end. */
export default function SheetButtons({ children }: { children: ReactNode }) {
  return <SheetFooter>{children}</SheetFooter>;
}
