'use client';

import React, { useId, useState } from 'react';
import { Alert, AlertTitle, Box, Button, Collapse, Link, Stack, Typography } from '@mui/material';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import type { FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { problemWords } from './problemWords';

export interface FleetProblemAlertProps {
  problem: FleetProblem;
  onRetry?: () => void;
  retrying?: boolean;
  /** Smaller, for lists (an account row, a step). */
  dense?: boolean;
  severity?: 'error' | 'warning';
  /** Shown above the problem, e.g. what this means for the page. */
  heading?: string;
}

/** Problems a person can fix by waiting or topping up, rather than errors in FLUJO. */
const WARNING_CODES = new Set<FleetProblem['code']>(['PROVIDER_BALANCE_LOW', 'PROVIDER_QUOTA', 'PROVIDER_NO_CAPACITY', 'COPY_PARTIAL', 'APP_PROGRAM_MISSING', 'MACHINE_BUSY']);

/**
 * One fleet problem in plain words and in the person's language: what happened, what to do next, a link to where it
 * is fixed, and, on request, the provider's or other machine's own words.
 */
export default function FleetProblemAlert({ problem, onRetry, retrying = false, dense = false, severity, heading }: FleetProblemAlertProps) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const tone = severity ?? (WARNING_CODES.has(problem.code) ? 'warning' : 'error');
  const words = problemWords(problem, t, locale);
  const detail = words.details.join('\n\n');
  return (
    <Alert
      severity={tone}
      variant="outlined"
      data-problem-code={problem.code}
      sx={{ borderRadius: 2.5, alignItems: 'flex-start', py: dense ? 0.25 : 0.75, bgcolor: 'background.paper', '& .MuiAlert-message': { minWidth: 0, flex: 1 } }}
      action={onRetry ? (
        <Button color="inherit" size="small" onClick={onRetry} disabled={retrying} startIcon={<ActionIcon.Retry fontSize="small" />} sx={{ whiteSpace: 'nowrap' }}>
          {t('fleet.problem.retry')}
        </Button>
      ) : undefined}
    >
      <AlertTitle sx={{ fontWeight: 700, mb: heading || words.action || detail || problem.href ? 0.4 : 0, fontSize: dense ? '0.85rem' : undefined }}>
        {heading ?? words.title}
      </AlertTitle>
      <Stack spacing={0.6}>
        {heading && <Typography variant="body2" sx={{ fontSize: dense ? '0.8rem' : undefined }}>{words.title}</Typography>}
        {words.action && (
          <Typography variant="body2" sx={{ fontSize: dense ? '0.8rem' : undefined }}>
            <Box component="span" sx={{ fontWeight: 650 }}>{t('fleet.problem.nextStep')} </Box>
            {words.action}
          </Typography>
        )}
        {(problem.href || detail) && (
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            {problem.href && (
              <Link href={problem.href} target="_blank" rel="noopener noreferrer" variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, fontWeight: 650 }}>
                {t('fleet.problem.openPage')}
                <OpenInNewRounded sx={{ fontSize: 14 }} />
              </Link>
            )}
            {detail && (
              <Button
                size="small"
                color="inherit"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={open}
                aria-controls={detailId}
                sx={{ minWidth: 0, px: 0.5, textDecoration: 'underline', textUnderlineOffset: 3, fontWeight: 600 }}
              >
                {open ? t('fleet.problem.hideDetails') : t('fleet.problem.showDetails')}
              </Button>
            )}
          </Stack>
        )}
        {detail && (
          <Collapse in={open} id={detailId}>
            <Box
              component="pre"
              sx={{
                m: 0,
                p: 1,
                borderRadius: 1.5,
                bgcolor: 'action.hover',
                fontFamily: 'var(--font-geist-mono), ui-monospace, monospace',
                fontSize: '0.75rem',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 220,
                overflow: 'auto',
              }}
            >
              {detail}
            </Box>
          </Collapse>
        )}
      </Stack>
    </Alert>
  );
}
