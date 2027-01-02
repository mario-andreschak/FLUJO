'use client';

import { useState } from 'react';
import { Checkbox, FormControlLabel, FormGroup, Typography } from '@mui/material';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Fold, Group } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import type { FlowNode } from '@/shared/types/flow';
import { FLUJO_SYSTEM_PROMPT_SECTION_IDS, normalizeExcludedSystemPromptSections } from '@/shared/utils/flujoSystemPrompt';
import { useAgentEditor, useStep } from '../editor';
import { Toggle } from './parts';

/** Which instructions the AI gets besides those of the step, and what that is in the end. */
export default function InstructionParts({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, save } = useAgentEditor();
  const { values, set } = useStep(step);
  const [showsAll, setShowsAll] = useState(false);
  useHasControl('properties.excludeModelPrompt', 'properties.excludeStartNodePrompt', 'properties.excludeSystemPrompt', 'properties.systemPromptPolicy', values.excludeSystemPrompt !== true && 'properties.excludeSystemPromptSections');
  const leftOut = normalizeExcludedSystemPromptSections(values.excludeSystemPromptSections);
  const chosen = [leftOut, values.excludeModelPrompt, values.excludeStartNodePrompt, values.excludeSystemPrompt, values.systemPromptPolicy].join();
  const all = useReading(showsAll ? [agent.id, step.id, chosen].join() : null, async () => {
    await save();
    return flowService.previewInstructions(agent.id, step.id);
  });
  return (
    <Group title={t('agentEdit.parts')}>
      <Toggle label={t('agentEdit.parts.model')} checked={values.excludeModelPrompt !== true} onChange={isOn => set({ excludeModelPrompt: isOn ? undefined : true })} />
      <Toggle label={t('agentEdit.parts.start')} checked={values.excludeStartNodePrompt !== true} onChange={isOn => set({ excludeStartNodePrompt: isOn ? undefined : true })} />
      <Toggle label={t('agentEdit.parts.flujo')} help={t('agentEdit.parts.flujo.help')} checked={values.excludeSystemPrompt !== true} onChange={isOn => set({ excludeSystemPrompt: isOn ? undefined : true })} />
      {values.excludeSystemPrompt !== true && (
        <FormGroup sx={{ pl: 1.5 }}>
          {FLUJO_SYSTEM_PROMPT_SECTION_IDS.map(id => (
            <FormControlLabel
              key={id}
              label={t(`agentEdit.parts.flujo.${id}`)}
              control={(
                <Checkbox size="small" checked={!leftOut.includes(id)} onChange={(_event, isOn) => {
                  const next = FLUJO_SYSTEM_PROMPT_SECTION_IDS.filter(item => item === id ? !isOn : leftOut.includes(item));
                  set({ excludeSystemPromptSections: next.length ? next : undefined });
                }} />
              )}
            />
          ))}
        </FormGroup>
      )}
      <Toggle
        label={t('agentEdit.parts.fresh')}
        help={t('agentEdit.parts.fresh.help')}
        checked={values.systemPromptPolicy === 'per-turn'}
        onChange={isOn => set({ systemPromptPolicy: isOn ? 'per-turn' : undefined })}
      />
      <Fold title={t('agentEdit.preview')} open={showsAll} onToggle={setShowsAll}>
        <Loaded from={all} failed={t('agentEdit.preview.failed')}>
          {text => <Typography component="pre" variant="body2" sx={{ m: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit' }}>{text}</Typography>}
        </Loaded>
      </Fold>
    </Group>
  );
}
