'use client';

import { useState, type ReactNode } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import { GuidanceField, ReasoningPatternNotice } from '@/frontend/components/models/GuidanceField';
import { PromptBuilder } from '@/frontend/components/shared/lazyEditors';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, NumberField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import {
  normalizeReasoningEffortOptions, parseReasoningEffortOptionsInput, type ModelConfigurationCapabilities, type OpenAiReasoningEffortWire,
} from '@/shared/types/model/provider';

const WIRES: OpenAiReasoningEffortWire[] = ['reasoning_effort', 'chat_template_kwargs', 'both'];

/** The levels a server of one's own knows, typed as a list. */
function ThinkingLevels({ model, onChange }: { model: Model; onChange: (changes: ModelChanges) => void }) {
  const { t } = useI18n();
  const savedText = (model.reasoningEffortOptions ?? []).join(', ');
  const [text, setText] = useState(savedText);
  useResetOnChange(savedText, next => {
    if (parseReasoningEffortOptionsInput(text).join(', ') !== next) setText(next);
  });
  const typed = parseReasoningEffortOptionsInput(text);
  const checked = normalizeReasoningEffortOptions(typed);
  return (
    <>
      <Field
        name="reasoningEffortOptions"
        label={t('models.modal.reasoningEffortOptions')}
        help={t('models.modal.reasoningEffortOptionsHelp')}
        error={typed.length && !checked.ok ? checked.error : undefined}
        placeholder="off, low, high, xhigh"
        value={text}
        onChange={event => {
          setText(event.target.value);
          const levels = parseReasoningEffortOptionsInput(event.target.value);
          if (levels.length && !normalizeReasoningEffortOptions(levels).ok) return;
          const isOutside = levels.length > 0 && model.reasoningEffort && !levels.includes(model.reasoningEffort);
          onChange({ reasoningEffortOptions: levels.length ? levels : null, ...(isOutside ? { reasoningEffort: null } : {}) });
        }}
      />
      <Field
        select
        name="reasoningEffortWire"
        label={t('models.modal.reasoningEffortWire')}
        help={t('models.modal.reasoningEffortWireHelp')}
        value={model.reasoningEffortWire ?? 'reasoning_effort'}
        onChange={event => {
          const wire = WIRES.find(item => item === event.target.value);
          onChange({ reasoningEffortWire: wire === 'reasoning_effort' ? null : wire });
        }}
      >
        {WIRES.map(wire => <MenuItem key={wire} value={wire}>{t(`models.modal.reasoningEffortWire.${wire}`)}</MenuItem>)}
      </Field>
    </>
  );
}

/** What few people ever change. Every field saves itself. */
export default function MoreSettings({ model, capabilities, onChange, children }: {
  model: Model;
  capabilities: ModelConfigurationCapabilities;
  onChange: (changes: ModelChanges) => void;
  children?: ReactNode;
}) {
  const { t, formatNumber } = useI18n();
  const { creativity } = capabilities;
  const unusedCreativity = capabilities.keepsUnusedCreativity && String(model.temperature ?? '').trim();
  const wholeNumber = t('ui.wholeNumber');
  useHasControl(
    'description', 'guidance', 'contextWindow', 'maxTurns',
    creativity ? 'temperature' : undefined,
    capabilities.thinkingBudget && 'thinkingBudget',
    capabilities.priority && 'serviceTier',
    capabilities.customEffortConfig && 'reasoningEffortOptions',
    capabilities.customEffortConfig && 'reasoningEffortWire',
    capabilities.maxOutputTokens && 'maxTokens',
  );
  return (
    <Stack spacing={2}>
      <Field
        name="description"
        label={t('models.modal.description')}
        multiline
        minRows={2}
        value={model.description ?? ''}
        onChange={event => onChange({ description: event.target.value || null })}
      />
      {creativity && (
        <NumberField
          name="temperature"
          label={t('models.modal.creativity')}
          help={t('models.modal.creativityHelp', creativity)}
          wrong={t('models.modal.creativityRange', creativity)}
          min={creativity.min}
          max={creativity.max}
          value={model.temperature?.trim() ? Number(model.temperature) : undefined}
          onNumber={value => onChange({ temperature: value === null ? null : String(value) })}
        />
      )}
      {unusedCreativity && (
        <Typography variant="body2" color="textSecondary">{t('models.modal.creativityUnusedForClaude', { value: unusedCreativity })}</Typography>
      )}
      {capabilities.thinkingBudget && (
        <NumberField
          name="thinkingBudget"
          label={t('models.modal.thinkingBudget')}
          help={t('models.modal.thinkingBudgetHelp')}
          isWhole
          wrong={wholeNumber}
          min={-1}
          value={model.thinkingBudget}
          onNumber={value => onChange({ thinkingBudget: value })}
        />
      )}
      {capabilities.priority && (
        <Field
          select
          name="serviceTier"
          label={t('models.modal.priority')}
          help={t('models.modal.priorityHelp')}
          value={model.serviceTier || 'default'}
          onChange={event => onChange({ serviceTier: event.target.value === 'priority' ? 'priority' : 'default' })}
        >
          <MenuItem value="default">{t('models.modal.standard')}</MenuItem>
          <MenuItem value="priority">{t('models.modal.priorityFaster')}</MenuItem>
        </Field>
      )}
      {capabilities.customEffortConfig && <ThinkingLevels model={model} onChange={onChange} />}
      <GuidanceField draft={model} value={model.guidance} onChange={guidance => onChange({ guidance })} />
      <ReasoningPatternNotice pattern={model.reasoningSchema} onRemove={() => onChange({ reasoningSchema: null })} />
      <NumberField
        name="contextWindow"
        label={t('aiModels.memory.label')}
        help={t('models.modal.contextWindowHelp')}
        isWhole
        wrong={wholeNumber}
        placeholder={formatNumber(200_000)}
        min={1}
        value={model.contextWindow}
        onNumber={value => onChange({ contextWindow: value })}
      />
      <NumberField
        name="maxTurns"
        label={t('models.modal.maxTurns')}
        help={t('models.modal.maxTurnsHelp')}
        isWhole
        wrong={wholeNumber}
        min={1}
        value={model.maxTurns}
        onNumber={value => onChange({ maxTurns: value })}
      />
      {capabilities.maxOutputTokens && (
        <NumberField
          name="maxTokens"
          label={t('models.modal.maxOutputTokens')}
          help={t('models.modal.maxOutputTokensHelp')}
          isWhole
          wrong={wholeNumber}
          min={1}
          value={model.maxTokens}
          onNumber={value => onChange({ maxTokens: value })}
        />
      )}
      {children}
    </Stack>
  );
}

/** What the AI is told before every question. */
export function AlwaysTold({ model, onChange, height = '260px' }: {
  model: Model;
  onChange: (changes: ModelChanges) => void;
  height?: string;
}) {
  const { t } = useI18n();
  useHasControl('promptTemplate');
  return (
    <div>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>{t('aiModels.alwaysTold.help')}</Typography>
      <PromptBuilder
        value={model.promptTemplate ?? ''}
        onChange={text => { if (text !== (model.promptTemplate ?? '')) onChange({ promptTemplate: text || null }); }}
        label=""
        height={height}
      />
    </div>
  );
}
