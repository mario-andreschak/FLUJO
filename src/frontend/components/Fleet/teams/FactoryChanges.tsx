'use client';

import { Stack, Typography } from '@mui/material';
import { StatusLabel, type StatusState } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FactoryChange } from './useFactoryRequests';

const STEPS = {
  sending: 'waiting', waiting: 'waiting', queued: 'waiting', running: 'running', retry: 'running', 'not-sent': 'sendFailed', done: 'done', failed: 'failed', refused: 'refused',
} as const satisfies Record<FactoryChange['status'], string>;
const STATES: Record<typeof STEPS[FactoryChange['status']], StatusState> = { waiting: 'working', running: 'working', done: 'done', failed: 'failed', refused: 'failed', sendFailed: 'failed' };

/** The changes asked for on this page and where each stands: FACTORY takes them up about once a minute. */
export default function FactoryChanges({ changes }: { changes: readonly FactoryChange[] }) {
  const { t } = useI18n();
  return (
    <Stack aria-live="polite" spacing={0.5}>
      {changes.map(({ key, kind, status, label, text }) => {
        const step = STEPS[status];
        return (
          <div key={key} data-testid={`fleet-change-${kind}`} data-status={status}>
            <StatusLabel state={STATES[step]} label={t(`ultrateam.fleet.request.${step}`, { what: label })} />
            {text && <Typography variant="body2" color="textSecondary">{text}</Typography>}
          </div>
        );
      })}
    </Stack>
  );
}
