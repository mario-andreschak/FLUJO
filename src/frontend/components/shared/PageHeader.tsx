"use client";

import { Box, Stack, Typography, useTheme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { ElementType, ReactNode } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';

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

/**
 * Shared page chrome for FLUJO's resource and workspace screens.
 * It keeps hierarchy, spacing, responsive action placement, and the ambient
 * product signature consistent without imposing a content layout.
 */
export default function PageHeader({
  title,
  titleKey,
  description,
  descriptionKey,
  eyebrow,
  eyebrowKey,
  icon: Icon,
  leading,
  badge,
  actions,
  compact = false,
  maxWidth = 1440,
}: PageHeaderProps) {
  const theme = useTheme();
  const { t } = useI18n();
  const resolvedTitle = titleKey ? t(titleKey) : title;
  const resolvedDescription = descriptionKey ? t(descriptionKey) : description;
  const resolvedEyebrow = eyebrowKey ? t(eyebrowKey) : eyebrow;

  return (
    <Box
      component="header"
      data-page-header
      sx={{
        position: 'relative',
        overflow: 'hidden',
        borderBottom: 1,
        borderColor: 'divider',
        background: `linear-gradient(110deg, ${alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.09 : 0.055)}, transparent 38%, ${alpha(theme.palette.secondary.main, 0.045)})`,
        '&::after': {
          position: 'absolute',
          top: -90,
          right: '8%',
          width: 220,
          height: 160,
          borderRadius: '50%',
          content: '""',
          pointerEvents: 'none',
          background: `radial-gradient(circle, ${alpha(theme.palette.primary.main, 0.16)}, transparent 68%)`,
          filter: 'blur(20px)',
        },
      }}
    >
      <Box
        data-page-header-content
        sx={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          width: '100%',
          maxWidth,
          mx: 'auto',
          px: compact ? { xs: 1, sm: 1.5 } : { xs: 2, sm: 3, lg: 4 },
          py: compact ? 0.5 : { xs: 1.4, sm: 1.75 },
          minHeight: compact ? 40 : undefined,
          alignItems: compact ? 'center' : { xs: 'flex-start', md: 'center' },
          justifyContent: 'space-between',
          flexDirection: compact ? 'row' : { xs: 'column', md: 'row' },
          gap: compact ? 1 : 1.5,
        }}
      >
        <Stack
          data-page-header-heading
          direction="row"
          spacing={compact ? 1 : 1.5}
          sx={{ alignItems: "center",  minWidth: 0, '& > .MuiIconButton-root': compact ? { width: 30, height: 30 } : undefined }}
        >
          {leading}
          {Icon && !compact && (
            <Box
              data-page-header-icon
              aria-hidden="true"
              sx={{
                display: 'grid',
                width: 36,
                height: 36,
                flexShrink: 0,
                placeItems: 'center',
                border: `1px solid ${alpha(theme.palette.primary.main, 0.24)}`,
                borderRadius: 1.25,
                color: 'primary.light',
                bgcolor: alpha(theme.palette.primary.main, 0.1),
                boxShadow: `inset 0 1px 0 ${alpha(theme.palette.common.white, 0.08)}, 0 10px 30px ${alpha(theme.palette.primary.main, 0.12)}`,
              }}
            >
              <Icon sx={{ fontSize: 20 }} />
            </Box>
          )}

          <Box
            data-page-header-title-block
            sx={compact
              ? { minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 1 }
              : { minWidth: 0 }}
          >
            {(eyebrow || badge) && (
              <Stack
                data-page-header-meta
                direction="row"
                spacing={1}
                sx={{ alignItems: "center",  mb: compact ? 0 : 0.35, flexShrink: 0 }}
              >
          {resolvedEyebrow && (
                  <Typography
                    sx={{
                      color: compact ? 'text.secondary' : 'primary.light',
                      fontSize: compact ? '0.64rem' : '0.67rem',
                      fontWeight: 780,
                      letterSpacing: '0.13em',
                      textTransform: 'uppercase',
                    }}
                  >
              {resolvedEyebrow}
                  </Typography>
                )}
                {badge}
              </Stack>
            )}
            <Typography
              data-page-header-title
              component="h1"
              variant="h5"
              sx={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                fontSize: compact ? '0.92rem' : undefined,
                fontWeight: compact ? 650 : undefined,
                flexShrink: compact ? 0 : undefined,
                maxWidth: compact ? '60%' : undefined,
                whiteSpace: compact ? 'nowrap' : { xs: 'normal', sm: 'nowrap' },
              }}
            >
            {resolvedTitle}
            </Typography>
          {resolvedDescription && (
              <Typography
                data-page-header-description
                variant="body2"
                color="text.secondary"
                noWrap={compact}
                title={compact && typeof resolvedDescription === 'string' ? resolvedDescription : undefined}
                sx={compact
                  ? { minWidth: 0, fontSize: '0.75rem' }
                  : { mt: 0.45, maxWidth: 720, textWrap: 'balance' }}
              >
              {resolvedDescription}
              </Typography>
            )}
          </Box>
        </Stack>

        {actions && (
          <Box
            data-page-header-actions
            sx={{
              display: 'flex',
              width: compact ? 'auto' : { xs: '100%', md: 'auto' },
              flexShrink: 0,
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 1,
              '& > .MuiButton-root': {
                flex: { xs: '1 1 auto', sm: '0 0 auto' },
              },
            }}
          >
            {actions}
          </Box>
        )}
      </Box>
    </Box>
  );
}
