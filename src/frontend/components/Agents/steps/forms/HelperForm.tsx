'use client';

import { Stack } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { CheckedField, ChoiceCards, Group, PickField, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor, useStep } from '../editor';
import { withValues } from '../stepEdits';
import { helpersToPick } from '../helpersToPick';
import { inputOfHelper, jobsOf, shownOfHelper, textOf } from '../stepValues';
import HelperJobs, { JobsTogether } from './HelperJobs';
import InstructionsField from './InstructionsField';
import SavedAnswer from './SavedAnswer';
import { Choice, NumberValue, Toggle } from './parts';

const SESSION_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

type Memory = 'per-visit' | 'per-run' | 'per-key';

/** Another agent that does this step, or helps with it. */
export default function HelperForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, agents, openAgent } = useAgentEditor();
  const { values, set, changeData } = useStep(step);
  const chosen = agents?.find(({ id }) => id === values.subflowId);
  const input = inputOfHelper(values);
  const jobs = jobsOf(values);
  const isOwnTask = input === 'isolated' && jobs !== 'list';
  useHasControl('properties.inputMode', 'properties.outputMode', jobs !== 'several' && 'properties.subflowId', isOwnTask && 'properties.promptTemplate');
  const choose = (id: string) => {
    const helper = agents?.find(item => item.id === id);
    if (helper) changeData(data => withValues({ ...data, label: helper.name }, { subflowId: id }));
  };
  return (
    <Stack spacing={2.5}>
      {jobs !== 'several' && (
        <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
          <PickField
            label={t('agentEdit.helper.which')}
            options={helpersToPick(agents, agent.id, t, chosen?.id)}
            value={chosen?.id}
            placeholder={t('agentPage.setup.pick')}
            error={agents && !chosen && values.subflowId ? t('agentEdit.helper.gone') : undefined}
            onPick={choose}
          />
          {chosen && <QuietButton onClick={() => openAgent(chosen.id)}>{t('agentEdit.helper.open', { name: chosen.name })}</QuietButton>}
        </Stack>
      )}
      <HelperJobs step={step} />
      <ChoiceCards
        label={t('agentEdit.helper.gets')}
        value={input}
        options={[
          { value: 'full-history', label: t('agentStep.gets.all'), about: t('agentStep.gets.all.about') },
          { value: 'latest-message', label: t('agentStep.gets.latest'), about: t('agentStep.gets.latest.about') },
          { value: 'isolated', label: t('agentStep.gets.task'), about: t('agentStep.gets.own.about') },
        ]}
        onChange={inputMode => set({ inputMode })}
      />
      {isOwnTask && (
        <InstructionsField label={t('agentEdit.helper.task')} minRows={3} value={textOf(values.promptTemplate)} onChange={promptTemplate => set({ promptTemplate })} />
      )}
      <ChoiceCards
        label={t('agentEdit.helper.shows')}
        value={shownOfHelper(values)}
        options={[
          { value: 'steps', label: t('agentEdit.helper.shows.all'), about: t('agentStep.shows.all.about') },
          { value: 'final-only', label: t('agentStep.passes.answer'), about: t('agentStep.shows.answer.about') },
        ]}
        onChange={next => set({ outputMode: next === 'steps' ? undefined : next })}
      />
    </Stack>
  );
}

export function HelperOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const memory: Memory = values.sessionScope === 'per-run' || values.sessionScope === 'per-key' ? values.sessionScope : 'per-visit';
  const savesChat = values.saveConversation !== false;
  const goesOn = savesChat && memory !== 'per-visit';
  useHasControl(
    'properties.saveConversation',
    inputOfHelper(values) === 'isolated' && 'properties.allowCallerPrompt',
    savesChat && 'properties.sessionScope',
    savesChat && memory === 'per-key' && 'properties.sessionKey',
    goesOn && 'properties.sessionInputMode',
    goesOn && 'properties.sessionTurnCap',
  );
  return (
    <Stack spacing={4}>
      <JobsTogether step={step} />
      <Group title={t('agentEdit.helper.work')}>
        {inputOfHelper(values) === 'isolated' && (
          <Toggle label={t('agentEdit.input.callerMay')} help={t('agentEdit.input.callerMay.help')} checked={values.allowCallerPrompt !== false} onChange={isOn => set({ allowCallerPrompt: isOn ? undefined : false })} />
        )}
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
              shown={textOf(values.sessionKey)}
              read={key => !key.trim() ? { key: undefined } : SESSION_KEY.test(key.trim()) ? { key: key.trim() } : null}
              onChange={({ key }) => set({ sessionKey: key })}
            />
          )}
          {goesOn && (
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
