'use client';

import React from 'react';
import { CircularProgress, Box, SxProps, Theme } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';

interface SpinnerProps {
  size?: 'small' | 'medium' | 'large';
  color?: 'primary' | 'secondary' | 'white';
  className?: string;
  sx?: SxProps<Theme>;
}

/** What is there within this time comes without a sign that it was waited for. */
const SHOWS_AFTER_MS = 300;

/**
 * A reusable spinner component for loading states
 */
const Spinner: React.FC<SpinnerProps> = ({ 
  size = 'medium', 
  color = 'primary',
  className = '',
  sx = {}
}) => {
  const { t } = useI18n();
  // Determine size in pixels
  const sizeInPx = {
    small: 16,
    medium: 24,
    large: 36
  }[size];
  
  // Determine color for MUI
  const muiColor = color === 'white' ? 'inherit' : color;
  
  // Custom styles for white color
  const customSx = color === 'white' ? {
    color: 'common.white',
    ...sx
  } : sx;

  return (
    <Box 
      component="span" 
      sx={{ 
        '@keyframes spinner-shows': { from: { visibility: 'hidden' } },
        animation: `spinner-shows 0s ${SHOWS_AFTER_MS}ms backwards`,
        display: 'inline-block',
        lineHeight: 0,
        ...customSx
      }} 
      className={className}
      role="status"
    >
      <CircularProgress
        size={sizeInPx}
        color={muiColor}
        aria-hidden="true"
      />
      <Box component="span" sx={visuallyHidden}>{t('common.loading')}</Box>
    </Box>
  );
};

export default Spinner;
