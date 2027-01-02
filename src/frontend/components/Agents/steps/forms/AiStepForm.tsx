'use client';

import { Box, FormLabel, Stack } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { ItemRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor } from '../editor';
import { instructionsOf, ownWaysOf, withInstructions } from '../instructions';
import { stepName } from '../stepWords';
import InputAndOutput from './InputAndOutput';
import InstructionsField from './InstructionsField';
import ModelField from './ModelField';
import { StepApps, StepFiles, StepHelpers } from './StepApps';

/** What somebody wrote for the AI of this step. */
export function Instructions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, apps, change, open } = useAgentEditor();
  useHasControl('properties.promptTemplate');
  const ways = ownWaysOf(agent, step);
  return (
    <>
      <InstructionsField
        step={step}
        label={t('agentEdit.instructions')}
        placeholder={t('agentEdit.instructions.example')}
        value={instructionsOf(agent, step)}
        onChange={text => change(current => withInstructions(current, step.id, text), `${step.id}:instructions`)}
      />
      {ways.length > 0 && (
        <Box role="group" aria-label={t('agentEdit.way.when')}>
          <FormLabel component="div" sx={{ mb: 0.75, color: 'text.primary', fontWeight: 570 }}>{t('agentEdit.way.when')}</FormLabel>
          {ways.map(({ id, to, words }) => <ItemRow key={id} primary={words} secondary={stepName(to, t, apps)} onSelect={() => open(id)} />)}
        </Box>
      )}
    </>
  );
}

/** What an AI does in this step. */
export default function AiStepForm({ step }: { step: FlowNode }) {
  const { agent } = useAgentEditor();
  /** FLUJO wrote the text of a step inside an agent with memory. */
  const isInner = agent.personaOwnership !== undefined;
  return (
    <Stack spacing={2.5}>
      {isInner && <ModelField step={step} />}
      <Instructions step={step} />
      {!isInner && <ModelField step={step} />}
      <StepApps step={step} />
      <StepHelpers step={step} />
      <StepFiles step={step} />
      <InputAndOutput step={step} />
    </Stack>
  );
}
