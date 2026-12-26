"use client";

import React, { useId } from 'react';
import { Box, Typography } from '@mui/material';
import { useIsSought } from './Sought';

/** Ids that tie the control to the words of its row. */
export interface SettingRowIds {
  /** Give it to the control, then the label names it and a click on the label reaches it. */
  id: string;
  /** For controls a label cannot reach by `id`, such as Select (`labelId`) or a group (`aria-labelledby`). */
  labelId: string;
  /** Undefined without a description. */
  descriptionId: string | undefined;
}

export interface SettingRowProps {
  label: React.ReactNode;
  description?: React.ReactNode;
  children: (ids: SettingRowIds) => React.ReactNode;
}

export default function SettingRow({ label, description, children }: SettingRowProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const isSought = useIsSought(label);
  const descriptionId = description ? `${id}-description` : undefined;

  return (
    <Box
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        columnGap: 3,
        rowGap: 1,
        py: 1.75,
        borderTop: 1,
        borderColor: 'divider',
        '&:first-of-type': { borderTop: 0 },
        ...(isSought ? { bgcolor: 'action.selected', boxShadow: theme => `-12px 0 0 ${theme.palette.action.selected}, 12px 0 0 ${theme.palette.action.selected}` } : {}),
      }}
    >
      <Box sx={{ minWidth: 0, flex: '1 1 220px', overflowWrap: 'anywhere' }}>
        <Typography component="label" data-known id={labelId} htmlFor={id} sx={{ display: 'block', fontWeight: 570 }}>
          {label}
        </Typography>
        {description ? (
          <Typography id={descriptionId} variant="body2" color="textSecondary">
            {description}
          </Typography>
        ) : null}
      </Box>
      <Box sx={{ minWidth: 0, maxWidth: '100%' }}>{children({ id, labelId, descriptionId })}</Box>
    </Box>
  );
}
