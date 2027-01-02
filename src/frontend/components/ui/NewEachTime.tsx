"use client";

import React, { Fragment, useState } from 'react';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';

/** What a window holds is new each time it opens, also when it opens again while it still fades away. */
export default function NewEachTime({ open, children }: { open: boolean; children: React.ReactNode }) {
  const [time, setTime] = useState(0);
  useResetOnChange(open, (isOpen) => { if (isOpen) setTime((before) => before + 1); });
  return <Fragment key={time}>{children}</Fragment>;
}
