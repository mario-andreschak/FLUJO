"use client";

import React from 'react';
import { Box } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';

export interface ListAndDetailsProps {
  list: React.ReactNode;
  details: React.ReactNode;
  detailsOpen: boolean;
  onBack: () => void;
}

export default function ListAndDetails({
  list,
  details,
  detailsOpen,
  onBack,
}: ListAndDetailsProps) {
  const { t } = useI18n();

  return (
    <Box
      data-testid="list-and-details"
      sx={{
        containerType: 'inline-size',
        display: 'grid',
        minWidth: 0,
        gap: 2,
        '& [data-list-pane]': { display: detailsOpen ? 'none' : 'block' },
        '& [data-details-pane]': { display: detailsOpen ? 'block' : 'none' },
        '@container (min-width: 640px)': {
          gridTemplateColumns: 'minmax(240px, 2fr) minmax(0, 3fr)',
          '& [data-list-pane]': { display: 'block' },
          '& [data-details-pane]': { display: detailsOpen ? 'block' : 'none' },
          '& [data-details-back]': { display: 'none' },
        },
      }}
    >
      <Box data-list-pane sx={{ minWidth: 0 }}>
        {list}
      </Box>
      <Box data-details-pane sx={{ minWidth: 0 }}>
        <Box data-details-back sx={{ mb: 1 }}>
          <QuietButton startIcon={<ArrowBackRounded />} onClick={onBack}>
            {t('ui.back')}
          </QuietButton>
        </Box>
        {details}
      </Box>
    </Box>
  );
}
