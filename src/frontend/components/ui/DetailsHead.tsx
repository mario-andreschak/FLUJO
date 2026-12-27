"use client";

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { useWayBack } from './ListAndDetails';

export interface DetailsHeadProps {
  /** Of the title, so that what surrounds it can be named by it. */
  id: string;
  /** Left out where the title stands above it already. */
  name?: ReactNode;
  about?: ReactNode;
  /** The buttons. */
  children?: ReactNode;
  /** Stays after the buttons, however long they are. */
  menu?: ReactNode;
  /** The last control in the head, with the word that says what it changes. */
  switcher?: ReactNode;
}

/** The head of what stands beside a list, or in a sheet. */
export default function DetailsHead({ id, name, about, children, menu, switcher }: DetailsHeadProps) {
  const wayBack = useWayBack(Boolean(name));
  return (
    <div>
      {name && (
        <Box data-details-title sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          {wayBack}
          <Typography id={id} component="h2" variant="h2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{name}</Typography>
        </Box>
      )}
      {about && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{about}</Typography>}
      {(children || menu || switcher) && (
        <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center', mt: 1.5 }}>
          <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', minWidth: 0, '&:empty': { display: 'none' } }}>{children}</Stack>
          {menu && <Box sx={{ flexShrink: 0, ml: children ? 0 : -1 }}>{menu}</Box>}
          {switcher && <Box sx={{ flexShrink: 0 }}>{switcher}</Box>}
        </Stack>
      )}
    </div>
  );
}
