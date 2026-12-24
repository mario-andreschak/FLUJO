'use client';

import { Stack } from '@mui/material';
import { MODEL_LEVEL_LABELS } from '@/frontend/components/models/levelLabels';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { getConversationModelCapabilities } from '@/shared/types/model/overrides';
import { normalizeCodeModeSetting, normalizeToolLoadingMode } from '@/shared/types/flow/toolLoading';
import { ULTRACODE_SETTINGS, normalizeUltracodeSetting } from '@/shared/types/workflow';
import { TOOL_RESULT_CUSTOM_MAX_KB, TOOL_RESULT_CUSTOM_MIN_KB, normalizeStepToolResultLimit } from '@/shared/toolResultLimit';
import { useAgentEditor, useStep } from '../editor';
import AbilityOptions from './AbilityOptions';
import InstructionParts from './InstructionParts';
import InstructionsField from './InstructionsField';
import SavedAnswer from './SavedAnswer';
import { Choice, Group, NumberValue, Toggle } from './parts';

const KB = 1024;
const FIRST_OWN_SIZE_KB = 64;

const number = (value: unknown) => {
  const found = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(found) ? found : undefined;
};

export default function AiStepOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  return (
    <Stack spacing={4}>
      <InputAndOutput step={step} />
      <Thinking step={step} />
      <Tools step={step} />
      <InstructionParts step={step} />
      <SavedAnswer step={step} />
      <AbilityOptions step={step} title={t('agentPage.abilities')} />
    </Stack>
  );
}

function InputAndOutput({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const input = values.inputMode === 'latest-message' || values.inputMode === 'isolated' ? values.inputMode : 'full-history';
  return (
    <Group title={t('agentPage.io')}>
      <Choice
        label={t('agentPage.input')}
        value={input}
        options={[
          { value: 'full-history', label: t('agentPage.input.all') },
          { value: 'latest-message', label: t('agentPage.input.latest') },
          { value: 'isolated', label: t('agentPage.input.own') },
        ]}
        onChange={next => set({ inputMode: next === 'full-history' ? undefined : next })}
      />
      {input === 'isolated' && (
        <>
          <InstructionsField
            step={step}
            label={t('agentPage.input.ownText')}
            minRows={3}
            value={typeof values.isolatedPrompt === 'string' ? values.isolatedPrompt : ''}
            onChange={isolatedPrompt => set({ isolatedPrompt })}
          />
          <Toggle
            label={t('agentPage.input.callerMay')}
            help={t('agentPage.input.callerMay.help')}
            checked={values.allowCallerPrompt !== false}
            onChange={isOn => set({ allowCallerPrompt: isOn ? undefined : false })}
          />
        </>
      )}
      <Choice
        label={t('agentPage.output')}
        value={values.outputMode === 'latest-message' ? 'latest-message' : 'full-conversation'}
        options={[
          { value: 'full-conversation', label: t('agentPage.output.all') },
          { value: 'latest-message', label: t('agentPage.output.answer') },
        ]}
        onChange={next => set({ outputMode: next === 'full-conversation' ? undefined : next })}
      />
    </Group>
  );
}

function Thinking({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { models } = useAgentEditor();
  const { values, set } = useStep(step);
  const model = models?.find(({ id }) => id === values.boundModel);
  const levels: string[] = (model && getConversationModelCapabilities(model, models).effortLevels) ?? [];
  const chosen = typeof values.reasoningEffort === 'string' ? values.reasoningEffort : '';
  return (
    <Group title={t('agentPage.thinking')}>
      {(levels.length > 0 || chosen) && (
        <Choice
          label={t('agentPage.effort')}
          value={chosen}
          options={['', ...new Set([...levels, ...(chosen ? [chosen] : [])])].map(level => ({
            value: level, label: level ? MODEL_LEVEL_LABELS[level] ? t(MODEL_LEVEL_LABELS[level]) : level : t('agentPage.asModel'),
          }))}
          onChange={level => set({ reasoningEffort: level || undefined })}
        />
      )}
      <Choice
        label={t('agentPage.workflows')}
        help={t('agentPage.workflows.help')}
        value={normalizeUltracodeSetting(values.ultracode)}
        options={ULTRACODE_SETTINGS.map(value => ({ value, label: t(`agentPage.workflows.${value}`) }))}
        onChange={next => set({ ultracode: next === 'off' ? undefined : next })}
      />
      <NumberValue
        label={t('agentPage.maxTurns')}
        help={t('agentPage.maxTurns.help')}
        wrong={t('agentPage.wholeNumber')}
        placeholder={t('agentPage.asModel')}
        value={number(values.maxTurns)}
        onChange={maxTurns => set({ maxTurns })}
      />
      <NumberValue
        label={t('agentPage.maxTokens')}
        help={t('agentPage.maxTokens.help')}
        wrong={t('agentPage.wholeNumber')}
        placeholder={t('agentPage.asModel')}
        value={number(values.maxTokens)}
        onChange={maxTokens => set({ maxTokens })}
      />
    </Group>
  );
}

function Tools({ step }: { step: FlowNode }) {
  const { t, formatNumber } = useI18n();
  const { values, set } = useStep(step);
  const limit = normalizeStepToolResultLimit(values.toolResultLimit);
  const sizes = { min: formatNumber(TOOL_RESULT_CUSTOM_MIN_KB), max: formatNumber(TOOL_RESULT_CUSTOM_MAX_KB) };
  return (
    <Group title={t('agentPage.tools')}>
      <Toggle
        label={t('agentPage.askFirst')}
        checked={values.requireApprovalForWrites === true}
        onChange={isOn => set({ requireApprovalForWrites: isOn || undefined })}
      />
      <Toggle
        label={t('agentPage.checklist')}
        checked={values.enableTodoTool === true}
        onChange={isOn => set({ enableTodoTool: isOn || undefined })}
      />
      <Choice
        label={t('agentPage.toolLoading')}
        help={t('agentPage.toolLoading.help')}
        value={normalizeToolLoadingMode(values.toolLoading)}
        options={(['auto', 'on-demand', 'up-front'] as const).map(value => ({ value, label: t(`agentPage.toolLoading.${value}`) }))}
        onChange={next => set({ toolLoading: next === 'auto' ? undefined : next })}
      />
      <Choice
        label={t('agentPage.scripts')}
        help={t('agentPage.scripts.help')}
        value={normalizeCodeModeSetting(values.codeMode)}
        options={(['auto', 'on', 'off'] as const).map(value => ({ value, label: t(`agentPage.scripts.${value}`) }))}
        onChange={next => set({ codeMode: next === 'auto' ? undefined : next })}
      />
      <Choice
        label={t('agentPage.resultSize')}
        help={t(limit?.mode === 'off' ? 'agentPage.resultSize.offHelp' : 'agentPage.resultSize.help')}
        value={limit?.mode ?? 'workspace'}
        options={(['workspace', 'auto', 'custom', 'off'] as const).map(value => ({ value, label: t(`agentPage.resultSize.${value}`) }))}
        onChange={next => set({
          toolResultLimit: next === 'workspace' ? undefined : next === 'custom' ? { mode: 'custom', maxBytes: FIRST_OWN_SIZE_KB * KB } : { mode: next },
        })}
      />
      {limit?.mode === 'custom' && (
        <NumberValue
          label={t('agentPage.resultSize.own')}
          help={t('agentPage.resultSize.ownHelp', sizes)}
          wrong={t('agentPage.numberFromTo', sizes)}
          isRequired
          min={TOOL_RESULT_CUSTOM_MIN_KB}
          max={TOOL_RESULT_CUSTOM_MAX_KB}
          value={limit.maxBytes / KB}
          onChange={kilobytes => set({ toolResultLimit: { mode: 'custom', maxBytes: (kilobytes ?? FIRST_OWN_SIZE_KB) * KB } })}
        />
      )}
    </Group>
  );
}
