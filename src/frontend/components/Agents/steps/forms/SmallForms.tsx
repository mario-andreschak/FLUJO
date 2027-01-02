'use client';

import { Stack, Typography } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useStep } from '../editor';
import InstructionsField from './InstructionsField';

const text = (value: unknown) => typeof value === 'string' ? value : '';

/** What holds for the whole agent. */
export function StartForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  useHasControl('properties.promptTemplate');
  return <InstructionsField label={t('agentEdit.whole')} help={t('agentEdit.whole.help')} value={text(values.promptTemplate)} onChange={promptTemplate => set({ promptTemplate })} />;
}

export function FinishForm() {
  const { t } = useI18n();
  return <Typography color="textSecondary">{t('agentEdit.finish.help')}</Typography>;
}

/** Tells automations that something happened, and goes on. */
export function SignalForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set, changeData } = useStep(step);
  const name = text(values.topic);
  useHasControl('label', 'properties.topic', 'properties.payloadTemplate');
  return (
    <Stack spacing={2.5}>
      <Field
        label={t('agentEdit.signal.name')}
        help={t('agentEdit.signal.name.help', { choice: t('automations.form.when.flow-event') })}
        placeholder={t('agentEdit.signal.name.example')}
        error={name.trim() ? undefined : t('agentEdit.signal.name.needed')}
        value={name}
        onChange={event => changeData(data => ({ ...data, label: event.target.value.trim() || 'Signal Node', properties: { ...data.properties, topic: event.target.value } }), 'topic')}
      />
      <Field
        label={t('agentEdit.signal.text')}
        help={t('agentEdit.signal.text.help')}
        multiline
        minRows={2}
        value={text(values.payloadTemplate)}
        onChange={event => set({ payloadTemplate: event.target.value || undefined })}
      />
    </Stack>
  );
}
