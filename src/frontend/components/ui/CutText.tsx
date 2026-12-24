"use client";

import React, { useId, useState } from 'react';
import { Box, Typography, type TypographyProps } from '@mui/material';

export interface CutTextProps extends Omit<TypographyProps, 'children'> {
  children: string;
  lines?: number;
}

export default function CutText({
  children,
  lines = 1,
  component = 'span',
  onBlur,
  onFocus,
  onMouseEnter,
  onMouseLeave,
  onTouchStart,
  sx,
  title,
  ...props
}: CutTextProps) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();
  const oneLine = lines === 1;

  return (
    <Box component="span" sx={{ position: 'relative', display: 'inline-block', minWidth: 0, maxWidth: '100%' }}>
      <Typography
        {...props}
        component={component}
        tabIndex={0}
        title={title ?? children}
        aria-describedby={open ? tooltipId : undefined}
        onMouseEnter={(event: React.MouseEvent<HTMLElement>) => {
          setOpen(true);
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event: React.MouseEvent<HTMLElement>) => {
          setOpen(false);
          onMouseLeave?.(event);
        }}
        onFocus={(event: React.FocusEvent<HTMLElement>) => {
          setOpen(true);
          onFocus?.(event);
        }}
        onBlur={(event: React.FocusEvent<HTMLElement>) => {
          setOpen(false);
          onBlur?.(event);
        }}
        onTouchStart={(event: React.TouchEvent<HTMLElement>) => {
          setOpen(true);
          onTouchStart?.(event);
        }}
        sx={[
          {
            display: oneLine ? 'block' : '-webkit-box',
            minWidth: 0,
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: oneLine ? 'nowrap' : 'normal',
            WebkitBoxOrient: oneLine ? undefined : 'vertical',
            WebkitLineClamp: String(lines),
          },
          ...(Array.isArray(sx) ? sx : [sx]),
        ]}
      >
        {children}
      </Typography>
      {open ? (
        <Box
          id={tooltipId}
          component="span"
          role="tooltip"
          sx={{
            position: 'absolute',
            zIndex: 'tooltip',
            top: '100%',
            left: 0,
            width: 'max-content',
            maxWidth: 'min(320px, 90vw)',
            mt: 0.5,
            p: 1,
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            color: 'text.primary',
            backgroundColor: 'background.paper',
            boxShadow: 2,
            whiteSpace: 'normal',
          }}
        >
          {children}
        </Box>
      ) : null}
    </Box>
  );
}
