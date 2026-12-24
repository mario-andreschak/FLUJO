'use client';

import { Stack } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonEntry } from './fixedEntries';
import { Choice, SavedName } from './parts';

export default function FixedPerson({ entry, onChange }: { entry: PersonEntry; onChange: (patch: Partial<PersonEntry>) => void }) {
  const { t } = useI18n();
  return (
    <Stack spacing={2}>
      <Field label={t('flows.human.prompt')} multiline value={entry.text} error={entry.text.trim() ? undefined : t('flows.human.issue.prompt')} onChange={event => onChange({ text: event.target.value })} />
      <Choice
        label={t('flows.human.onReject')}
        value={entry.onReject ?? 'stop'}
        options={[{ value: 'stop', label: t('flows.human.choiceStop') }, { value: 'continue', label: t('agentPage.person.goOn') }]}
        onChange={onReject => onChange({ onReject })}
      />
      <SavedName label={t('agentPage.saved.variable')} help={t('agentPage.fixed.person.saved')} value={entry.captureVariable} onChange={captureVariable => onChange({ captureVariable })} />
    </Stack>
  );
}
