"use client";

import React, { useId } from 'react';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { Box, FormLabel, InputAdornment, TextField, type TextFieldProps, Typography } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';

export interface FieldProps extends Omit<TextFieldProps, 'label' | 'helperText' | 'error'> {
  label: React.ReactNode;
  /** The label, a text then, is only for screen readers: what the field is for stands beside it, or it can only be one thing. */
  isLabelHidden?: boolean;
  help?: React.ReactNode;
  /** `true` where the reason stands somewhere else. */
  error?: React.ReactNode;
}

/** Every field of FLUJO. Its label stands above it. A search has its label, a text, inside. */
export default function Field({ label, isLabelHidden = false, help, error, id, slotProps, disabled, ...props }: FieldProps) {
  const isLookOnly = useIsLookOnly();
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const labelId = `${inputId}-label`;
  const isSearch = props.type === 'search';
  const hasLabelAbove = !isSearch && !isLabelHidden;
  const problem = error === true ? null : error;

  const field = (
    <TextField
      fullWidth={hasLabelAbove}
      {...(isSearch ? { placeholder: String(label) } : {})}
      {...props}
      disabled={disabled || (isLookOnly && !isSearch)}
      id={inputId}
      error={Boolean(error)}
      helperText={help || problem ? (
        <>
          {problem ? <Typography component="div" variant="inherit" role="alert">{problem}</Typography> : null}
          {help ? <Typography component="span" variant="inherit" color="textSecondary" sx={{ display: 'block' }}>{help}</Typography> : null}
        </>
      ) : undefined}
      slotProps={{
        ...slotProps,
        formHelperText: { component: 'div' },
        select: { ...(hasLabelAbove ? { labelId } : {}), displayEmpty: true, ...slotProps?.select },
        ...(hasLabelAbove ? {} : { htmlInput: { 'aria-label': String(label), ...slotProps?.htmlInput } }),
        ...(isSearch ? { input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment>, ...slotProps?.input } } : {}),
      }}
    />
  );

  return hasLabelAbove ? (
    <Box sx={{ minWidth: 0 }}>
      <FormLabel
        id={labelId}
        htmlFor={inputId}
        required={props.required}
        sx={{ display: 'block', mb: 0.75, color: 'text.primary', fontWeight: 570, overflowWrap: 'anywhere' }}
      >
        {label}
      </FormLabel>
      {field}
    </Box>
  ) : field;
}
