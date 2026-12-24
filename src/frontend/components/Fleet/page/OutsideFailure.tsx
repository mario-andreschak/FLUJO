'use client';

import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { OutsideAgentError } from '@/frontend/services/a2a';

export interface Failure { text: string; otherAddress?: string }

export const failureOf = (error: unknown): Failure => ({
  text: error instanceof Error ? error.message : String(error),
  otherAddress: error instanceof OutsideAgentError ? error.otherAddress : undefined,
});

/** What went wrong with an agent. When it answers at another address, the person can agree to that one. */
export default function OutsideFailure({ failure: { text, otherAddress }, isBusy, onAgree }: { failure: Failure; isBusy: boolean; onAgree: (address: string) => void }) {
  const { t } = useI18n();
  return (
    <Alert
      severity={otherAddress ? 'warning' : 'error'}
      action={otherAddress && <QuietButton size="small" disabled={isBusy} onClick={() => onAgree(otherAddress)}>{t('fleet.outside.useAddress')}</QuietButton>}
      sx={{ overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0 } }}
    >
      {otherAddress ? t('fleet.outside.otherAddress', { address: otherAddress }) : text}
    </Alert>
  );
}
