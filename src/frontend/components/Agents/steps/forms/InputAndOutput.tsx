'use client';

import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { ChoiceCards, Group } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useStep } from '../editor';
import { inputOfAi, outputOfAi, textOf } from '../stepValues';
import InstructionsField from './InstructionsField';
import { Toggle } from './parts';

/** What an AI step sees of the chat, and what the steps after it see of its work. */
export default function InputAndOutput({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const input = inputOfAi(values);
  useHasControl('properties.inputMode', 'properties.outputMode', ...(input === 'isolated' ? ['properties.isolatedPrompt', 'properties.allowCallerPrompt'] : []));
  return (
    <Group title={t('agentEdit.io')}>
      <ChoiceCards
        label={t('agentEdit.input')}
        value={input}
        options={[
          { value: 'full-history', label: t('agentStep.gets.all'), about: t('agentStep.gets.all.about') },
          { value: 'latest-message', label: t('agentStep.gets.latest'), about: t('agentStep.gets.latest.about') },
          { value: 'isolated', label: t('agentStep.gets.own'), about: t('agentStep.gets.own.about') },
        ]}
        onChange={next => set({ inputMode: next === 'full-history' ? undefined : next })}
      />
      {input === 'isolated' && (
        <>
          <InstructionsField
            step={step}
            label={t('agentEdit.input.ownText')}
            minRows={3}
            value={textOf(values.isolatedPrompt)}
            onChange={isolatedPrompt => set({ isolatedPrompt })}
          />
          <Toggle
            label={t('agentEdit.input.callerMay')}
            help={t('agentEdit.input.callerMay.help')}
            checked={values.allowCallerPrompt !== false}
            onChange={isOn => set({ allowCallerPrompt: isOn ? undefined : false })}
          />
        </>
      )}
      <ChoiceCards
        label={t('agentEdit.output')}
        value={outputOfAi(values)}
        options={[
          { value: 'full-conversation', label: t('agentStep.passes.all'), about: t('agentStep.passes.all.about') },
          { value: 'latest-message', label: t('agentStep.passes.answer'), about: t('agentStep.passes.answer.about') },
        ]}
        onChange={next => set({ outputMode: next === 'full-conversation' ? undefined : next })}
      />
    </Group>
  );
}
