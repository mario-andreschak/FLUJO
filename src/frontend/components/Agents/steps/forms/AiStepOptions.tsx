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
      <AbilityOptions step={step} title={t('agentEdit.abilities')} />
    </Stack>
  );
}

function InputAndOutput({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const input = values.inputMode === 'latest-message' || values.inputMode === 'isolated' ? values.inputMode : 'full-history';
  return (
    <Group title={t('agentEdit.io')}>
      <Choice
        label={t('agentEdit.input')}
        value={input}
        options={[
          { value: 'full-history', label: t('agentEdit.input.all') },
          { value: 'latest-message', label: t('agentEdit.input.latest') },
          { value: 'isolated', label: t('agentEdit.input.own') },
        ]}
        onChange={next => set({ inputMode: next === 'full-history' ? undefined : next })}
      />
      {input === 'isolated' && (
        <>
          <InstructionsField
            step={step}
            label={t('agentEdit.input.ownText')}
            minRows={3}
            value={typeof values.isolatedPrompt === 'string' ? values.isolatedPrompt : ''}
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
      <Choice
        label={t('agentEdit.output')}
        value={values.outputMode === 'latest-message' ? 'latest-message' : 'full-conversation'}
        options={[
          { value: 'full-conversation', label: t('agentEdit.output.all') },
          { value: 'latest-message', label: t('agentEdit.output.answer') },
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
  const can = model && models && getConversationModelCapabilities(model, models);
  const wordsOf = (level: string) => {
    if (level === '') return t('agentEdit.asModel');
    if (level === 'default') return t('models.modal.standard');
    if (level === 'priority') return t('models.modal.priorityFaster');
    return MODEL_LEVEL_LABELS[level] ? t(MODEL_LEVEL_LABELS[level]) : level;
  };
  const levels: { field: string; label: string; offered?: string[] }[] = [
    { field: 'reasoningEffort', label: t('agentEdit.effort'), offered: can?.effortLevels },
    { field: 'thinkingLevel', label: t('models.modal.thinkingLevel'), offered: can?.thinkingLevels },
    { field: 'serviceTier', label: t('models.modal.priority'), offered: can?.priority ? ['default', 'priority'] : undefined },
  ];
  const creativity = number(values.temperature);
  const { min, max } = can?.creativity ?? { min: 0, max: 2 };
  return (
    <Group title={t('agentEdit.thinking')}>
      {levels.map(({ field, label, offered = [] }) => {
        const saved = values[field];
        const chosen = typeof saved === 'string' ? saved : '';
        return (offered.length > 0 || chosen) && (
          <Choice
            key={field}
            label={label}
            value={chosen}
            options={[...new Set(['', ...offered, chosen])].map(level => ({ value: level, label: wordsOf(level) }))}
            onChange={level => set({ [field]: level || undefined })}
          />
        );
      })}
      {(can?.creativity || creativity !== undefined) && (
        <NumberValue
          label={t('models.modal.creativity')}
          wrong={t('chat.input.creativityRange', { min, max })}
          placeholder={t('agentEdit.asModel')}
          value={creativity}
          min={min}
          max={max}
          isWhole={false}
          onChange={temperature => set({ temperature })}
        />
      )}
      <Choice
        label={t('agentEdit.workflows')}
        help={t('agentEdit.workflows.help')}
        value={normalizeUltracodeSetting(values.ultracode)}
        options={ULTRACODE_SETTINGS.map(value => ({ value, label: t(`agentEdit.workflows.${value}`) }))}
        onChange={next => set({ ultracode: next === 'off' ? undefined : next })}
      />
      <NumberValue
        label={t('agentEdit.maxTurns')}
        help={t('agentEdit.maxTurns.help')}
        wrong={t('agentEdit.wholeNumber')}
        placeholder={t('agentEdit.asModel')}
        value={number(values.maxTurns)}
        onChange={maxTurns => set({ maxTurns })}
      />
      <NumberValue
        label={t('agentEdit.maxTokens')}
        help={t('agentEdit.maxTokens.help')}
        wrong={t('agentEdit.wholeNumber')}
        placeholder={t('agentEdit.asModel')}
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
    <Group title={t('agentEdit.tools')}>
      <Toggle
        label={t('agentEdit.askFirst')}
        checked={values.requireApprovalForWrites === true}
        onChange={isOn => set({ requireApprovalForWrites: isOn || undefined })}
      />
      <Toggle
        label={t('agentEdit.mayAsk')}
        help={t('agentEdit.mayAsk.help')}
        checked={values.allowQuestion !== false}
        onChange={isOn => set({ allowQuestion: isOn ? undefined : false })}
      />
      <Toggle
        label={t('agentEdit.checklist')}
        checked={values.enableTodoTool === true}
        onChange={isOn => set({ enableTodoTool: isOn || undefined })}
      />
      <Choice
        label={t('agentEdit.toolLoading')}
        help={t('agentEdit.toolLoading.help')}
        value={normalizeToolLoadingMode(values.toolLoading)}
        options={(['auto', 'on-demand', 'up-front'] as const).map(value => ({ value, label: t(`agentEdit.toolLoading.${value}`) }))}
        onChange={next => set({ toolLoading: next === 'auto' ? undefined : next })}
      />
      <Choice
        label={t('agentEdit.scripts')}
        help={t('agentEdit.scripts.help')}
        value={normalizeCodeModeSetting(values.codeMode)}
        options={(['auto', 'on', 'off'] as const).map(value => ({ value, label: t(`agentEdit.scripts.${value}`) }))}
        onChange={next => set({ codeMode: next === 'auto' ? undefined : next })}
      />
      <Choice
        label={t('agentEdit.resultSize')}
        help={t(limit?.mode === 'off' ? 'agentEdit.resultSize.offHelp' : 'agentEdit.resultSize.help')}
        value={limit?.mode ?? 'workspace'}
        options={(['workspace', 'auto', 'custom', 'off'] as const).map(value => ({ value, label: t(`agentEdit.resultSize.${value}`) }))}
        onChange={next => set({
          toolResultLimit: next === 'workspace' ? undefined : next === 'custom' ? { mode: 'custom', maxBytes: FIRST_OWN_SIZE_KB * KB } : { mode: next },
        })}
      />
      {limit?.mode === 'custom' && (
        <NumberValue
          label={t('agentEdit.resultSize.own')}
          help={t('agentEdit.resultSize.ownHelp', sizes)}
          wrong={t('agentEdit.numberFromTo', sizes)}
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
