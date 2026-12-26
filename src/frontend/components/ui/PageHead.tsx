"use client";

import React from 'react';
import Link from 'next/link';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { Box, IconButton, Typography, useMediaQuery, useTheme } from '@mui/material';
import QuietButton from './QuietButton';

export interface PageHeadProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  /** Where the page belongs. Before the title, on a phone as an arrow. */
  back?: { label: string; href?: string; onClick?: () => void };
  /** Before the title, for example a picture. */
  leading?: React.ReactNode;
  /** After the title, for example a state. On a phone below it. */
  badge?: React.ReactNode;
  /** One low bar for pages that need the height: smaller title, the description beside it and not on a phone. */
  compact?: boolean;
}

function WayBack({ label, href, onClick }: NonNullable<PageHeadProps['back']>) {
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  if (isPhone) return <IconButton {...(href ? { component: Link, href } : { onClick })} aria-label={label} edge="start"><ArrowBackRounded /></IconButton>;
  return (
    <>
      <QuietButton href={href} onClick={onClick} sx={{ mx: -0.75, px: 0.75, color: 'text.secondary', fontWeight: 'fontWeightRegular' }}>{label}</QuietButton>
      <Typography component="span" aria-hidden color="textSecondary">/</Typography>
    </>
  );
}

export default function PageHead({ title, description, action, back, leading, badge, compact = false }: PageHeadProps) {
  return (
    <Box
      component="header"
      sx={{ display: 'flex', flexWrap: compact ? { xs: 'nowrap', sm: 'wrap' } : 'wrap', alignItems: compact ? { xs: 'center', sm: 'flex-start' } : 'flex-start', columnGap: compact ? { xs: 1, sm: 3 } : 3, rowGap: 1.5 }}
    >
      <Box sx={{ minWidth: 0, flex: '1 1 160px' }}>
        <Box sx={{ display: 'flex', flexWrap: compact ? { xs: 'nowrap', sm: 'wrap' } : 'wrap', alignItems: 'center', gap: 1, minHeight: 36 }}>
          {back && <WayBack {...back} />}
          {leading}
          <Box sx={{ minWidth: 0, display: compact ? { xs: 'block', sm: 'contents' } : 'contents' }}>
            <Typography component="h1" variant={compact ? 'h3' : 'h1'} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {title}
            </Typography>
            {badge}
          </Box>
          {description && compact ? (
            <Typography component="div" variant="body2" color="textSecondary" sx={{ minWidth: 0, display: { xs: 'none', sm: 'block' } }}>
              {description}
            </Typography>
          ) : null}
        </Box>
        {description && !compact ? (
          <Typography color="textSecondary" sx={{ mt: 0.5, maxWidth: 720 }}>
            {description}
          </Typography>
        ) : null}
      </Box>
      {action ? (
        <Box sx={{ minWidth: 0, display: 'flex', flexWrap: compact ? { xs: 'nowrap', sm: 'wrap' } : 'wrap', flexShrink: compact ? { xs: 0, sm: 1 } : 1, alignItems: 'center', gap: 1 }}>
          {action}
        </Box>
      ) : null}
    </Box>
  );
}
