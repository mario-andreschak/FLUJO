'use client';

import { useState } from 'react';
import { MenuItem, Stack } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { EdgeConditionTarget } from '@/utils/shared/edgeConditions';
import { DECISION_QUESTION_TYPES, decisionAnswerNames, type DecisionQuestion } from '@/utils/shared/modelDecision';
import { useAgentEditor } from '../editor';
import { answersAsText, answersFromText, type CheckEntry } from './fixedEntries';
import { Choice, SavedName } from './parts';

const NOTHING = '';

/** An AI answers one question that later steps can go by. */
export default function FixedCheck({ entry, onChange }: { entry: CheckEntry; onChange: (patch: Partial<CheckEntry>) => void }) {
  const { t } = useI18n();
  const { models } = useAgentEditor();
  const { question } = entry;
  const [answers, setAnswers] = useState(() => answersAsText(question));
  const ask = (patch: Partial<DecisionQuestion>) => onChange({ question: { ...question, ...patch } });
  return (
    <Stack spacing={2}>
      <Field label={t('flows.static.decisionInstructions')} multiline value={question.instructions} error={question.instructions.trim() ? undefined : t('agentEdit.fixed.check.needed')} onChange={event => ask({ instructions: event.target.value })} />
      <Field
        select
        label={t('agentEdit.model')}
        value={models?.some(({ id }) => id === entry.boundModel) ? entry.boundModel : NOTHING}
        error={models && !models.some(({ id }) => id === entry.boundModel) ? t('agentEdit.model.needed') : undefined}
        help={t('agentEdit.fixed.check.model')}
        onChange={event => onChange({ boundModel: event.target.value })}
      >
        {models?.map(model => <MenuItem key={model.id} value={model.id}>{nameOfModel(model)}</MenuItem>)}
      </Field>
      <Choice
        label={t('flows.static.decisionType')}
        value={question.type}
        options={DECISION_QUESTION_TYPES.map(value => ({ value, label: t(value === 'choice' ? 'flows.static.decisionChoice' : value === 'score' ? 'flows.static.decisionScore' : 'flows.static.decisionNoul') }))}
        onChange={type => ask({ type, options: answersFromText(type, answers) })}
      />
      {question.type !== 'noul' && (
        <Field
          label={t('flows.static.decisionOptions')}
          help={t(question.type === 'score' ? 'flows.static.decisionOptionsScoreHelp' : 'flows.static.decisionOptionsChoiceHelp')}
          multiline
          minRows={2}
          value={answers}
          onChange={event => {
            setAnswers(event.target.value);
            ask({ options: answersFromText(question.type, event.target.value) });
          }}
        />
      )}
      <Field label={t('flows.static.decisionCriteria')} multiline value={question.criteria ?? ''} onChange={event => ask({ criteria: event.target.value || undefined })} />
      <Choice<EdgeConditionTarget>
        label={t('flows.static.decisionTarget')}
        value={entry.target ?? 'last-user'}
        options={(['last-user', 'last-assistant', 'last-message', 'variable'] as const).map(value => ({ value, label: t(`agentEdit.way.look.${value}`) }))}
        onChange={target => onChange({ target })}
      />
      {entry.target === 'variable' && <SavedName label={t('agentEdit.saved.name')} value={entry.variable} onChange={variable => onChange({ variable })} />}
      <SavedName label={t('agentEdit.saved.variable')} help={t('agentEdit.fixed.check.saved')} value={entry.captureVariable} onChange={captureVariable => onChange({ captureVariable: captureVariable ?? 'check' })} />
      <Choice
        label={t('agentEdit.fixed.check.onFailure')}
        value={entry.onFailure ?? 'fail'}
        options={[{ value: 'fail', label: t('agentEdit.fixed.onError.stop') }, { value: 'continue', label: t('agentEdit.fixed.onError.goOn') }]}
        onChange={onFailure => onChange({ onFailure, ...(onFailure === 'fail' ? { failureValue: undefined } : {}) })}
      />
      {entry.onFailure === 'continue' && (
        <Choice
          label={t('flows.static.decisionFailureValue')}
          value={entry.failureValue ?? NOTHING}
          options={[{ value: NOTHING, label: t('flows.static.decisionFailureNone') }, ...decisionAnswerNames(question).map(value => ({ value, label: value }))]}
          onChange={value => onChange({ failureValue: value || undefined })}
        />
      )}
    </Stack>
  );
}
