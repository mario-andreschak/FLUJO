'use client';

import { Stack } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonEntry } from './fixedEntries';
import { Choice, NeededText, SavedName } from './parts';

export default function FixedPerson({ entry, onChange }: { entry: PersonEntry; onChange: (patch: Partial<PersonEntry>) => void }) {
  const { t } = useI18n();
  return (
    <Stack spacing={2}>
      <NeededText label={t('flows.human.prompt')} needed={t('flows.human.issue.prompt')} value={entry.text} onChange={text => onChange({ text })} />
      <Choice
        label={t('flows.human.onReject')}
        value={entry.onReject ?? 'stop'}
        options={[{ value: 'stop', label: t('flows.human.choiceStop') }, { value: 'continue', label: t('agentEdit.person.goOn') }]}
        onChange={onReject => onChange({ onReject })}
      />
      <SavedName label={t('agentEdit.saved.variable')} help={t('agentEdit.fixed.person.saved')} value={entry.captureVariable} onChange={captureVariable => onChange({ captureVariable })} />
    </Stack>
  );
}
