"use client";

import React, { type ElementType, type ReactNode } from 'react';
import { Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import PageHead from '@/frontend/components/ui/PageHead';

export interface PageHeaderProps {
  title?: ReactNode;
  titleKey?: TranslationKey;
  description?: ReactNode;
  descriptionKey?: TranslationKey;
  eyebrow?: string;
  eyebrowKey?: TranslationKey;
  icon?: ElementType;
  leading?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
  maxWidth?: number | string;
}

export default function PageHeader({
  title,
  titleKey,
  description,
  descriptionKey,
  icon: Icon,
  leading,
  badge,
  actions,
  maxWidth = 1200,
}: PageHeaderProps) {
  const { t } = useI18n();
  const resolvedTitle = titleKey ? t(titleKey) : title;
  const resolvedDescription = descriptionKey ? t(descriptionKey) : description;
  const heading = (
    <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
      {leading}
      {Icon ? <Icon aria-hidden="true" fontSize="small" /> : null}
      <Box component="span" sx={{ minWidth: 0 }}>{resolvedTitle}</Box>
      {badge}
    </Box>
  );

  return (
    <Box
      data-page-header
      sx={{
        width: '100%',
        maxWidth,
        mx: 'auto',
        px: { xs: 2, sm: 3, lg: 4 },
        pt: 2,
        borderBottom: 1,
        borderColor: 'divider',
      }}
    >
      <PageHead title={heading} description={resolvedDescription} action={actions} />
    </Box>
  );
}
