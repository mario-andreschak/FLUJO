'use client';

import { Alert, Box, Link, Typography } from '@mui/material';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetProblem } from '@/shared/types/fleet';
import { problemWords } from './problemWords';

export interface FleetProblemAlertProps {
  problem: FleetProblem;
  /** The machine that has the problem, where one is meant. */
  machine?: string;
  onRetry?: () => void;
  retrying?: boolean;
  /** Smaller, for one row of a list. */
  dense?: boolean;
  severity?: 'error' | 'warning';
  /** Said in place of the words of the problem, where the page says the same better. */
  title?: string;
  /** Shown above the problem, such as what it means for the page. */
  heading?: string;
  onClose?: () => void;
}

/** Problems a person can fix by waiting or topping up, rather than errors in FLUJO. */
const WARNING_CODES = new Set<FleetProblem['code']>(['PROVIDER_BALANCE_LOW', 'PROVIDER_QUOTA', 'PROVIDER_NO_CAPACITY', 'COPY_PARTIAL', 'APP_PROGRAM_MISSING', 'MACHINE_BUSY']);

/**
 * One problem in plain words and in the person's language: what happened, what to do next, a link to where it is
 * fixed, and, on request, the provider's or other machine's own words.
 */
export default function FleetProblemAlert({ problem, machine, onRetry, retrying = false, dense = false, severity, title: ownTitle, heading, onClose }: FleetProblemAlertProps) {
  const { t, locale } = useI18n();
  const { title: said, action, details } = problemWords(problem, t, locale, machine);
  const title = ownTitle ?? said;
  const small = dense ? 'body2' : 'body1';
  return (
    <Alert
      severity={severity ?? (WARNING_CODES.has(problem.code) ? 'warning' : 'error')}
      data-problem-code={problem.code}
      sx={{ py: dense ? 0.25 : 0.75, overflowWrap: 'anywhere' }}
      onClose={onClose}
      action={onRetry && <QuietButton size="small" disabled={retrying} onClick={onRetry}>{t('ui.tryAgain')}</QuietButton>}
    >
      <Typography variant={small} sx={{ fontWeight: 570 }}>{heading ?? title}</Typography>
      {heading && <Typography variant={small}>{title}</Typography>}
      {action && <Typography variant={small}>{action}</Typography>}
      {problem.href && <Link href={problem.href} target="_blank" rel="noopener noreferrer" variant={small}>{t('fleet.problem.openPage')}</Link>}
      {details.length > 0 && (
        <Fold title={t('ui.details')}>
          <Box component="pre" sx={{ m: 0, typography: 'body2', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{details.join('\n\n')}</Box>
        </Fold>
      )}
    </Alert>
  );
}
