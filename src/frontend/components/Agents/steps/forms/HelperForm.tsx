'use client';

import { MenuItem, Stack, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor, useStep } from '../editor';
import { withValues } from '../stepEdits';
import InstructionsField from './InstructionsField';
import SavedAnswer from './SavedAnswer';
import { CheckedField, Choice, Group, NumberValue, Toggle } from './parts';

const MOST_AT_ONCE = 16;
const DEFAULT_AT_ONCE = 4;
const SESSION_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

type Input = 'full-history' | 'latest-message' | 'isolated';
type Memory = 'per-visit' | 'per-run' | 'per-key';

const text = (value: unknown) => typeof value === 'string' ? value : '';

const inputOf = (values: Record<string, unknown>): Input =>
  values.inputMode === 'full-history' || values.inputMode === 'latest-message' || values.inputMode === 'isolated'
    ? values.inputMode : text(values.promptTemplate).trim() ? 'isolated' : 'full-history';

/** Another agent that does this step, or helps with it. */
export default function HelperForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, agents, openAgent } = useAgentEditor();
  const { values, set, changeData } = useStep(step);
  const chosen = agents?.find(({ id }) => id === values.subflowId);
  const input = inputOf(values);
  const choose = (id: string) => {
    const helper = agents?.find(item => item.id === id);
    if (helper) changeData(data => withValues({ ...data, label: helper.name }, { subflowId: id }));
  };
  return (
    <Stack spacing={2.5}>
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Field
          select
          label={t('agentEdit.helper.which')}
          value={chosen?.id ?? ''}
          error={agents && !chosen ? t(values.subflowId ? 'agentEdit.helper.gone' : 'agentEdit.helper.choose') : undefined}
          onChange={event => choose(event.target.value)}
        >
          {agents?.filter(({ id }) => id !== agent.id).map(({ id, name }) => <MenuItem key={id} value={id} sx={{ whiteSpace: 'normal' }}>{name}</MenuItem>)}
        </Field>
        {chosen && <QuietButton onClick={() => openAgent(chosen.id)}>{t('agentEdit.helper.open', { name: chosen.name })}</QuietButton>}
      </Stack>
      {hasOldCopies(values) && <Typography variant="body2" color="textSecondary">{t('agentEdit.helper.oldCopies')}</Typography>}
      <Choice<Input>
        label={t('agentEdit.helper.gets')}
        value={input}
        options={[
          { value: 'full-history', label: t('agentEdit.input.all') },
          { value: 'latest-message', label: t('agentEdit.input.latest') },
          { value: 'isolated', label: t('agentEdit.helper.gets.task') },
        ]}
        onChange={inputMode => set({ inputMode })}
      />
      {input === 'isolated' && (
        <InstructionsField label={t('agentEdit.helper.task')} minRows={3} value={text(values.promptTemplate)} onChange={promptTemplate => set({ promptTemplate })} />
      )}
    </Stack>
  );
}

/** Copies set up by versions of FLUJO long ago still run as they were. */
const hasOldCopies = ({ parallelSubflowIds, parallelSubflowIdsVar, mapOverList, spawnBriefs }: Record<string, unknown>) =>
  [parallelSubflowIds, spawnBriefs].some(list => Array.isArray(list) && list.length > 0) || Boolean(parallelSubflowIdsVar) || mapOverList === true;

export function HelperOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const memory: Memory = values.sessionScope === 'per-run' || values.sessionScope === 'per-key' ? values.sessionScope : 'per-visit';
  const savesChat = values.saveConversation !== false;
  const amounts = { min: 1, max: MOST_AT_ONCE };
  return (
    <Stack spacing={4}>
      <Group title={t('agentEdit.helper.work')}>
        {inputOf(values) === 'isolated' && (
          <Toggle label={t('agentEdit.input.callerMay')} help={t('agentEdit.input.callerMay.help')} checked={values.allowCallerPrompt !== false} onChange={isOn => set({ allowCallerPrompt: isOn ? undefined : false })} />
        )}
        <NumberValue
          label={t('agentEdit.helper.atOnce')}
          help={t('agentEdit.helper.atOnce.help')}
          wrong={t('agentEdit.numberFromTo', amounts)}
          placeholder={String(DEFAULT_AT_ONCE)}
          max={MOST_AT_ONCE}
          value={typeof values.concurrencyLimit === 'number' ? values.concurrencyLimit : undefined}
          onChange={concurrencyLimit => set({ concurrencyLimit })}
        />
        <Choice
          label={t('agentEdit.helper.shows')}
          value={values.outputMode === 'final-only' ? 'final-only' : 'steps'}
          options={[{ value: 'steps', label: t('agentEdit.helper.shows.all') }, { value: 'final-only', label: t('agentEdit.output.answer') }]}
          onChange={next => set({ outputMode: next === 'steps' ? undefined : next })}
        />
        <Toggle label={t('agentEdit.helper.saves')} help={t('agentEdit.helper.saves.help')} checked={savesChat} onChange={isOn => set({ saveConversation: isOn ? undefined : false, ...(isOn ? {} : { sessionScope: undefined }) })} />
      </Group>
      {savesChat && (
        <Group title={t('agentEdit.helper.memory')}>
          <Choice<Memory>
            label={t('agentEdit.helper.memory.label')}
            value={memory}
            options={(['per-visit', 'per-run', 'per-key'] as const).map(value => ({ value, label: t(`agentEdit.helper.memory.${value}`) }))}
            onChange={next => set({ sessionScope: next === 'per-visit' ? undefined : next })}
          />
          {memory === 'per-key' && (
            <CheckedField<{ key: string | undefined }>
              label={t('agentEdit.helper.key')}
              help={t('agentEdit.helper.key.help')}
              wrong={t('agentEdit.helper.key.wrong')}
              shown={text(values.sessionKey)}
              read={key => !key.trim() ? { key: undefined } : SESSION_KEY.test(key.trim()) ? { key: key.trim() } : null}
              onChange={({ key }) => set({ sessionKey: key })}
            />
          )}
          {memory !== 'per-visit' && (
            <>
              <Choice
                label={t('agentEdit.helper.earlier')}
                value={values.sessionInputMode === 'summary' ? 'summary' : 'resume'}
                options={[{ value: 'resume', label: t('agentEdit.helper.earlier.all') }, { value: 'summary', label: t('agentEdit.helper.earlier.summary') }]}
                onChange={next => set({ sessionInputMode: next === 'resume' ? undefined : next })}
              />
              <NumberValue
                label={t('agentEdit.helper.turns')}
                wrong={t('agentEdit.wholeNumber')}
                placeholder={t('agentEdit.helper.turns.all')}
                value={typeof values.sessionTurnCap === 'number' ? values.sessionTurnCap : undefined}
                onChange={sessionTurnCap => set({ sessionTurnCap })}
              />
            </>
          )}
        </Group>
      )}
      <SavedAnswer step={step} />
    </Stack>
  );
}
