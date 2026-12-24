"use client";

import type { ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';

export interface DetailsHeadProps {
  /** Of the title, so that what surrounds it can be named by it. */
  id: string;
  /** Left out where the title stands above it already. */
  name?: ReactNode;
  about?: ReactNode;
  /** A row of buttons, with the menu at its end. */
  children?: ReactNode;
}

/** The head of what stands beside a list, or in a sheet. */
export default function DetailsHead({ id, name, about, children }: DetailsHeadProps) {
  return (
    <div>
      {name && <Typography id={id} component="h2" variant="h2" sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>}
      {about && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{about}</Typography>}
      {children && <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center', mt: 1.5 }}>{children}</Stack>}
    </div>
  );
}
