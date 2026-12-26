"use client";

import React, { useId } from 'react';
import { Box, FormLabel, TextField, type TextFieldProps, Typography } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';

export interface FieldProps extends Omit<TextFieldProps, 'label' | 'helperText' | 'error'> {
  label: React.ReactNode;
  help?: React.ReactNode;
  error?: React.ReactNode;
}

export default function Field({ label, help, error, id, slotProps, disabled, ...props }: FieldProps) {
  const isLookOnly = useIsLookOnly();
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const labelId = `${inputId}-label`;

  return (
    <Box sx={{ minWidth: 0 }}>
      <FormLabel
        id={labelId}
        htmlFor={inputId}
        required={props.required}
        sx={{ display: 'block', mb: 0.75, color: 'text.primary', fontWeight: 570, overflowWrap: 'anywhere' }}
      >
        {label}
      </FormLabel>
      <TextField
        fullWidth
        {...props}
        disabled={disabled || (isLookOnly && props.type !== 'search')}
        id={inputId}
        error={Boolean(error)}
        helperText={help || error ? (
          <>
            {error ? <Typography component="div" variant="inherit" role="alert">{error}</Typography> : null}
            {help ? <Typography component="span" variant="inherit" color="textSecondary" sx={{ display: 'block' }}>{help}</Typography> : null}
          </>
        ) : undefined}
        slotProps={{ ...slotProps, formHelperText: { component: 'div' }, select: { labelId, displayEmpty: true, ...slotProps?.select } }}
      />
    </Box>
  );
}
