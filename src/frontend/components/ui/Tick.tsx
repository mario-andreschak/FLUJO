import React from 'react';
import CheckBoxOutlineBlankRounded from '@mui/icons-material/CheckBoxOutlineBlankRounded';
import CheckBoxRounded from '@mui/icons-material/CheckBoxRounded';
import type { SxProps } from '@mui/material';

/** Draws the box of a row or a choice that is itself the checkbox, which says to everybody whether it is chosen. */
export default function Tick({ isChosen, isSmall = false, sx }: { isChosen: boolean; isSmall?: boolean; sx?: SxProps }) {
  const Icon = isChosen ? CheckBoxRounded : CheckBoxOutlineBlankRounded;
  return <Icon fontSize={isSmall ? 'small' : 'medium'} sx={{ color: isChosen ? 'primary.main' : 'grey.400', ...sx }} />;
}
