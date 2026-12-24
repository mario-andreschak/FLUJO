"use client";

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';

export interface DetailsHeadProps {
  /** Of the title, so that what surrounds it can be named by it. */
  id: string;
  /** Left out where the title stands above it already. */
  name?: ReactNode;
  about?: ReactNode;
  /** The buttons. */
  children?: ReactNode;
  /** Stays beside the first row of buttons, however long they are. */
  menu?: ReactNode;
}

/** The head of what stands beside a list, or in a sheet. */
export default function DetailsHead({ id, name, about, children, menu }: DetailsHeadProps) {
  return (
    <div>
      {name && <Typography id={id} component="h2" variant="h2" sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>}
      {about && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{about}</Typography>}
      {(children || menu) && (
        <Stack direction="row" useFlexGap spacing={1} sx={{ mt: 1.5 }}>
          <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', minWidth: 0, '&:empty': { display: 'none' } }}>{children}</Stack>
          {menu && <Box sx={{ flexShrink: 0 }}>{menu}</Box>}
        </Stack>
      )}
    </div>
  );
}
