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
  icon?: ElementType;
  leading?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  /** One low bar without the description, for pages that need the height (the agent editor, Fleet). */
  compact?: boolean;
  /** Width of the content below, so the title starts where it starts. */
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
  compact = false,
  maxWidth = 'none',
}: PageHeaderProps) {
  const { t } = useI18n();

  return (
    <Box
      data-page-header
      sx={{ borderBottom: 1, borderColor: 'divider', px: compact ? 1.5 : { xs: 2, md: 3 }, py: compact ? 0.25 : 2 }}
    >
      <Box sx={{ maxWidth, mx: 'auto' }}>
        <PageHead
          title={titleKey ? t(titleKey) : title}
          description={descriptionKey ? t(descriptionKey) : description}
          action={actions}
          leading={leading ?? (Icon && !compact ? <Icon aria-hidden="true" fontSize="small" sx={{ color: 'text.secondary' }} /> : null)}
          badge={badge}
          compact={compact}
        />
      </Box>
    </Box>
  );
}
