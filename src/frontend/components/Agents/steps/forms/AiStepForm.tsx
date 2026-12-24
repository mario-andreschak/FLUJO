'use client';

import { Stack } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useStep } from '../editor';
import InstructionsField from './InstructionsField';
import ModelField from './ModelField';
import { StepApps, StepFiles, StepHelpers } from './StepApps';

/** What an AI does in this step. */
export default function AiStepForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  return (
    <Stack spacing={2.5}>
      <InstructionsField
        step={step}
        label={t('agentEdit.instructions')}
        placeholder={t('agentEdit.instructions.example')}
        value={typeof values.promptTemplate === 'string' ? values.promptTemplate : ''}
        onChange={promptTemplate => set({ promptTemplate })}
      />
      <ModelField step={step} />
      <StepApps step={step} />
      <StepHelpers step={step} />
      <StepFiles step={step} />
    </Stack>
  );
}
