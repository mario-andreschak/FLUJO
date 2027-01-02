'use client';

import { useState } from 'react';
import { MenuItem, Stack } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { ChoiceCards, Field, Group } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import {
  DEFAULT_HUMAN_OUTPUT_VARIABLE, MAX_HUMAN_TIMEOUT_MINUTES, humanTimeoutMinutes,
  type HumanStepMode, type HumanStepProperties,
} from '@/utils/shared/humanStep';
import { useAgentEditor, useStep } from '../editor';
import { changeStep, withValues } from '../stepEdits';
import AfterAnswers from './AfterAnswers';
import PersonQuestions from './PersonQuestions';
import { Choice, NeededText, NumberValue, SavedName } from './parts';

const UNITS = { days: 24 * 60, hours: 60, minutes: 1 } as const;
type Unit = keyof typeof UNITS;

const usePersonStep = (step: FlowNode) => {
  const { values, set } = useStep(step);
  return { person: values as HumanStepProperties, set: set as (next: Partial<HumanStepProperties>) => void };
};

/** The agent stops here until a person has answered. */
export default function PersonStepForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { changeWithUndo } = useAgentEditor();
  const { person, set } = usePersonStep(step);
  const mode = person.mode ?? 'approval';
  const review = person.review;
  useHasControl('properties.prompt', 'properties.mode', ...(mode === 'input' ? ['properties.fields'] : ['properties.review.source', review?.source === 'variable' && 'properties.review.variable']));
  const setReview = (next: Partial<NonNullable<HumanStepProperties['review']>>) => {
    const { source = 'last-assistant', variable, format } = { ...review, ...next };
    const isPlain = source === 'last-assistant' && format !== 'json';
    set({ review: isPlain ? undefined : { source, ...(source === 'variable' ? { variable: variable ?? '' } : {}), ...(format === 'json' ? { format } : {}) } });
  };
  const removeQuestion = (index: number, title: string) => changeWithUndo(agent => changeStep(agent, step.id, data =>
    withValues(data, { fields: (data.properties as HumanStepProperties).fields?.filter((_, at) => at !== index) })), title);
  return (
    <Stack spacing={2.5}>
      <NeededText
        label={t('flows.human.prompt')}
        needed={t('flows.human.issue.prompt')}
        value={person.prompt ?? ''}
        placeholder={t('flows.human.defaultPrompt')}
        minRows={3}
        onChange={prompt => set({ prompt })}
      />
      <ChoiceCards<HumanStepMode>
        label={t('flows.human.modeLabel')}
        value={mode}
        options={(['approval', 'input', 'edit'] as const).map(value => ({ value, label: t(`flows.human.mode.${value}`), about: t(`flows.human.modeHelp.${value}`) }))}
        onChange={next => set({ mode: next, ...(next === 'input' ? { review: undefined, fields: person.fields ?? [] } : { fields: undefined }) })}
      />
      {mode === 'input' ? <PersonQuestions questions={person.fields ?? []} onChange={fields => set({ fields })} onRemove={removeQuestion} /> : (
        <>
          <Choice
            label={t('flows.human.reviewSource')}
            value={review?.source ?? 'last-assistant'}
            options={[
              { value: 'last-assistant', label: t('flows.human.reviewLastAnswer') },
              { value: 'variable', label: t('agentEdit.person.savedAnswer') },
            ]}
            onChange={source => setReview({ source })}
          />
          {review?.source === 'variable' && (
            <SavedName label={t('agentEdit.saved.name')} value={review.variable} onChange={variable => setReview({ variable: variable ?? '' })} />
          )}
        </>
      )}
      <AfterAnswers step={step} />
    </Stack>
  );
}

export function PersonStepOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { person, set } = usePersonStep(step);
  const minutes = humanTimeoutMinutes(person);
  useHasControl('properties.timeoutMinutes', 'properties.outputVariable', person.mode === 'edit' && 'properties.review.format');
  const hasLimit = minutes !== undefined;
  const [chosenUnit, setChosenUnit] = useState<Unit>('days');
  const unit = [chosenUnit, ...Object.keys(UNITS) as Unit[]].find(key => !hasLimit || minutes % UNITS[key] === 0) ?? 'minutes';
  const name = person.outputVariable ?? DEFAULT_HUMAN_OUTPUT_VARIABLE;
  return (
    <Stack spacing={4}>
      <Group title={t('agentEdit.person.time')}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
          <NumberValue
            label={t('flows.human.waitFor')}
            help={t('flows.human.waitForHelp')}
            wrong={t('flows.human.issue.timeout')}
            max={Math.floor(MAX_HUMAN_TIMEOUT_MINUTES / UNITS[unit])}
            value={minutes && minutes / UNITS[unit]}
            onChange={amount => set(amount ? { timeoutMinutes: amount * UNITS[unit] } : { timeoutMinutes: undefined, onTimeout: undefined, timedOutText: undefined })}
          />
          <Field select label={t('flows.human.waitUnit')} value={unit} onChange={event => {
            const next = event.target.value as Unit;
            setChosenUnit(next);
            if (minutes) set({ timeoutMinutes: Math.min(minutes / UNITS[unit] * UNITS[next], MAX_HUMAN_TIMEOUT_MINUTES) });
          }}>
            {(Object.keys(UNITS) as Unit[]).map(key => <MenuItem key={key} value={key}>{t(`flows.human.unit.${key}`)}</MenuItem>)}
          </Field>
        </Stack>
      </Group>
      <Group title={t('agentEdit.saved.title')}>
        <SavedName
          label={t('agentEdit.saved.name')}
          help={t('flows.human.outputVariableHelp', { name })}
          placeholder={DEFAULT_HUMAN_OUTPUT_VARIABLE}
          value={person.outputVariable}
          onChange={outputVariable => set({ outputVariable: outputVariable === DEFAULT_HUMAN_OUTPUT_VARIABLE ? undefined : outputVariable })}
        />
        {person.mode === 'edit' && (
          <Choice
            label={t('flows.human.reviewFormat')}
            value={person.review?.format ?? 'text'}
            options={[{ value: 'text', label: t('flows.human.formatText') }, { value: 'json', label: t('flows.human.formatJson') }]}
            onChange={format => {
              const review = person.review ?? { source: 'last-assistant' as const };
              set({ review: format === 'json' ? { ...review, format } : review.source === 'variable' ? { ...review, format: undefined } : undefined });
            }}
          />
        )}
      </Group>
    </Stack>
  );
}
