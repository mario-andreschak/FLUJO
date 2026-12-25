'use client';

import { useState } from 'react';
import { MenuItem, Stack } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import {
  DEFAULT_HUMAN_OUTPUT_VARIABLE, MAX_HUMAN_TIMEOUT_MINUTES, humanTimeoutMinutes,
  type HumanNoChoice, type HumanStepMode, type HumanStepProperties,
} from '@/utils/shared/humanStep';
import { useAgentEditor, useStep } from '../editor';
import { changeStep, withValues } from '../stepEdits';
import PersonQuestions from './PersonQuestions';
import { Choice, Group, NumberValue, SavedName } from './parts';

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
  const setReview = (next: Partial<NonNullable<HumanStepProperties['review']>>) => {
    const { source = 'last-assistant', variable, format } = { ...review, ...next };
    const isPlain = source === 'last-assistant' && format !== 'json';
    set({ review: isPlain ? undefined : { source, ...(source === 'variable' ? { variable: variable ?? '' } : {}), ...(format === 'json' ? { format } : {}) } });
  };
  const removeQuestion = (index: number, title: string) => changeWithUndo(agent => changeStep(agent, step.id, data =>
    withValues(data, { fields: (data.properties as HumanStepProperties).fields?.filter((_, at) => at !== index) })), title, t('agentEdit.removed'));
  return (
    <Stack spacing={2.5}>
      <Field
        label={t('flows.human.prompt')}
        value={person.prompt ?? ''}
        placeholder={t('flows.human.defaultPrompt')}
        error={person.prompt?.trim() ? undefined : t('flows.human.issue.prompt')}
        multiline
        minRows={3}
        onChange={event => set({ prompt: event.target.value })}
      />
      <Choice<HumanStepMode>
        label={t('flows.human.modeLabel')}
        help={t(`flows.human.modeHelp.${mode}`)}
        value={mode}
        options={(['approval', 'input', 'edit'] as const).map(value => ({ value, label: t(`flows.human.mode.${value}`) }))}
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
    </Stack>
  );
}

export function PersonStepOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { person, set } = usePersonStep(step);
  const minutes = humanTimeoutMinutes(person);
  const hasLimit = minutes !== undefined;
  const [chosenUnit, setChosenUnit] = useState<Unit>('days');
  const unit = [chosenUnit, ...Object.keys(UNITS) as Unit[]].find(key => !hasLimit || minutes % UNITS[key] === 0) ?? 'minutes';
  const name = person.outputVariable ?? DEFAULT_HUMAN_OUTPUT_VARIABLE;
  const choices = [
    { value: 'stop', label: t('flows.human.choiceStop') },
    { value: 'continue', label: t('agentEdit.person.goOn') },
  ] as const;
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
        {hasLimit && (
          <Choice<HumanNoChoice> label={t('flows.human.onTimeout')} value={person.onTimeout ?? 'stop'} options={choices} onChange={next => set({ onTimeout: next === 'stop' ? undefined : next })} />
        )}
        {hasLimit && person.onTimeout !== 'continue' && (
          <Field label={t('flows.human.timedOutText')} value={person.timedOutText ?? ''} placeholder={t('flows.human.timedOutTextDefault')} onChange={event => set({ timedOutText: event.target.value || undefined })} />
        )}
      </Group>
      <Group title={t('agentEdit.person.otherwise')}>
        <Choice<HumanNoChoice> label={t('flows.human.onReject')} value={person.onReject ?? 'stop'} options={choices} onChange={next => set({ onReject: next === 'stop' ? undefined : next })} />
        {person.onReject !== 'continue' && (
          <Field label={t('flows.human.rejectedText')} value={person.rejectedText ?? ''} placeholder={t('flows.human.rejectedTextDefault')} onChange={event => set({ rejectedText: event.target.value || undefined })} />
        )}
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
