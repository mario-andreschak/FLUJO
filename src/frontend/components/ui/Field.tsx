"use client";

import React, { useId } from 'react';
import { Stack, TextField, type TextFieldProps, Typography } from '@mui/material';

export interface FieldProps extends Omit<TextFieldProps, 'label' | 'helperText' | 'error'> {
  label: React.ReactNode;
  help?: React.ReactNode;
  error?: React.ReactNode;
}

export default function Field({ label, help, error, id, ...props }: FieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const helpId = help ? `${inputId}-help` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <Stack spacing={0.5}>
      <TextField
        {...props}
        id={inputId}
        label={label}
        error={Boolean(error)}
        slotProps={{
          ...props.slotProps,
          htmlInput: { 'aria-describedby': describedBy },
        }}
      />
      {help ? (
        <Typography id={helpId} variant="body2" color="text.secondary">
          {help}
        </Typography>
      ) : null}
      {error ? (
        <Typography id={errorId} variant="body2" color="error.main" role="alert">
          {error}
        </Typography>
      ) : null}
    </Stack>
  );
}
