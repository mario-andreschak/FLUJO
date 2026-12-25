'use client';

import { Stack, Typography } from '@mui/material';
import ValueDifference from '@/frontend/components/MachineChanges/ValueDifference';
import { MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MachineChangeValue } from '@/shared/types/fleet';

/** Every value in which the agent as it is now differs from an older version. */
export default function VersionChanges({ values, onUse }: { values: readonly MachineChangeValue[]; onUse: () => void }) {
  const { t } = useI18n();
  if (values.length === 0) return <Typography>{t('agentEdit.versions.same')}</Typography>;
  return (
    <Stack spacing={2.5}>
      {values.map(value => <ValueDifference key={`${value.step ?? ''}:${value.field}`} value={value} />)}
      <MainButton onClick={onUse} sx={{ alignSelf: 'flex-start' }}>{t('agentEdit.versions.use')}</MainButton>
    </Stack>
  );
}
