"use client";

import React, { createContext, useContext } from 'react';
import { Box } from '@mui/material';

/** What the person looks for on this page. Rows that name it are marked. */
const SoughtContext = createContext<((text: string) => boolean) | undefined>(undefined);

export const Sought = SoughtContext.Provider;

export function useIsSought(label: React.ReactNode): boolean {
  const isSought = useContext(SoughtContext);
  return isSought !== undefined && typeof label === 'string' && isSought(label);
}

/** A name that is marked because it fits best. */
export function SoughtText({ children }: { children: string }) {
  return <Box component="mark" sx={{ bgcolor: 'action.selected', color: 'inherit', borderRadius: 1, mx: -0.75, px: 0.75 }}>{children}</Box>;
}
