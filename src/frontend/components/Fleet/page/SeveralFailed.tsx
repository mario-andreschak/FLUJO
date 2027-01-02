'use client';

import { Alert, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { problemWords } from '../problemWords';
import { SEVERAL_LABELS, type FailedOnSome } from './useSeveralMachines';

/** On which machines it did not work, those with the same reason in one line. */
export default function SeveralFailed({ failed: { action, machines }, onClose }: { failed: FailedOnSome; onClose: () => void }) {
  const { t, tp, locale, formatList } = useI18n();
  const byReason = [...Map.groupBy(machines, ({ problem }) => problemWords(problem, t, locale).title)];
  return (
    <Alert severity="warning" onClose={onClose} sx={{ overflowWrap: 'anywhere' }}>
      <Typography variant="body2" sx={{ fontWeight: 570 }}>{tp('machines.several.failed', machines.length, { what: t(SEVERAL_LABELS[action]) })}</Typography>
      {byReason.map(([reason, those]) => (
        <Typography key={reason} variant="body2">{t('machines.several.reason', { machines: formatList(those.map(({ name }) => name)), reason })}</Typography>
      ))}
    </Alert>
  );
}
