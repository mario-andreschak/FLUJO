"use client";

import React, { useState } from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Popover,
  Slider,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import PsychologyOutlinedIcon from '@mui/icons-material/PsychologyOutlined';
import SpeedOutlinedIcon from '@mui/icons-material/SpeedOutlined';
import TuneIcon from '@mui/icons-material/Tune';
import CheckIcon from '@mui/icons-material/Check';
import CardPickerDialog from '@/frontend/components/shared/CardPickerDialog';
import type { CardPickerItem } from '@/frontend/components/shared/CardPickerGrid';
import ModelCard from '@/frontend/components/models/list/ModelCard';
import { MODEL_LEVEL_LABELS } from '@/frontend/components/models/levelLabels';
import { useCardPicker } from '@/frontend/hooks/useCardPicker';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { withListedCapabilities } from '@/shared/types/model/listedCapabilities';
import { resolveModelAdapter, type ModelConfigurationCapabilities } from '@/shared/types/model/provider';
import {
  getConversationModelCapabilities,
  sanitizeConversationModelOverrides,
  type ConversationModelOverrides,
} from '@/shared/types/model/overrides';
import type { CardGroup } from '@/utils/shared/cardGrouping';
import { useChatModels } from './hooks/useChatModels';
import { useKeyChange } from './hooks/useKeyedState';
import { useListedModel } from './hooks/useListedModel';

export interface QuickChatModelControlsProps {
  /** The AI this Quick Chat runs on. */
  modelId: string | null;
  /** What this chat changed compared with the AI's saved settings. */
  overrides?: ConversationModelOverrides;
  onChangeModel: (modelId: string) => void;
  onChangeOverrides: (overrides: ConversationModelOverrides | undefined) => void;
  disabled?: boolean;
  /** Shown on the chips while they are disabled. */
  disabledReason?: string;
  large?: boolean;
  fullScreenPicker?: boolean;
}

interface LevelMenuProps<Level extends string> {
  testId: string;
  icon: React.ReactElement;
  tooltip: string;
  label: string;
  defaultLabel: string;
  levels: ReadonlyArray<{ value: Level; label: string }>;
  selected: Level | undefined;
  onSelect: (level: Level | undefined) => void;
  onOpenChange?: (open: boolean) => void;
  loading?: boolean;
  disabled: boolean;
  size: 'small' | 'medium';
}

function LevelMenu<Level extends string>({
  testId, icon, tooltip, label, defaultLabel, levels, selected, onSelect, onOpenChange, loading = false, disabled, size,
}: LevelMenuProps<Level>) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => {
    setAnchor(null);
    onOpenChange?.(false);
  };
  const choose = (level: Level | undefined) => {
    close();
    if (level !== selected) onSelect(level);
  };
  useKeyChange(disabled, () => setAnchor(null));

  return (
    <>
      <Tooltip disableInteractive title={tooltip}>
        <span>
          <Chip
            data-testid={testId}
            icon={icon}
            label={label}
            size={size}
            color={selected ? 'primary' : 'default'}
            variant={selected ? 'filled' : 'outlined'}
            onClick={(event) => {
              setAnchor(event.currentTarget);
              onOpenChange?.(true);
            }}
            disabled={disabled}
            aria-haspopup="menu"
          />
        </span>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      >
        <MenuItem selected={!selected} onClick={() => choose(undefined)}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            {!selected ? <CheckIcon fontSize="small" /> : null}
          </ListItemIcon>
          <ListItemText primary={defaultLabel} />
        </MenuItem>
        <Divider />
        {loading ? (
          <MenuItem disabled>
            <CircularProgress size={18} />
          </MenuItem>
        ) : levels.map((level) => (
          <MenuItem key={level.value} selected={level.value === selected} onClick={() => choose(level.value)}>
            <ListItemIcon sx={{ minWidth: 28 }}>
              {level.value === selected ? <CheckIcon fontSize="small" /> : null}
            </ListItemIcon>
            <ListItemText primary={level.label} />
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

interface ParametersMenuProps {
  capabilities: ModelConfigurationCapabilities;
  model: Model;
  overrides: ConversationModelOverrides | undefined;
  onChange: (change: Pick<ConversationModelOverrides, 'temperature' | 'maxTokens'>) => void;
  tooltip: string;
  disabled: boolean;
  size: 'small' | 'medium';
}

const ParametersMenu: React.FC<ParametersMenuProps> = ({
  capabilities, model, overrides, onChange, tooltip, disabled, size,
}) => {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [creativityDraft, setCreativityDraft] = useState('');
  const [maxTokensDraft, setMaxTokensDraft] = useState('');
  useKeyChange(disabled, () => setAnchor(null));

  const { creativity, maxOutputTokens } = capabilities;
  const savedCreativity = String(model.temperature ?? '').trim() || '0';
  const changed = overrides?.temperature !== undefined || overrides?.maxTokens !== undefined;

  const creativityText = creativityDraft.trim();
  const creativityValue = Number(creativityText);
  const creativityInvalid = Boolean(creativity) && creativityText !== '' && !(
    creativity && creativityValue >= creativity.min && creativityValue <= creativity.max
  );
  const maxTokensText = maxTokensDraft.trim();
  const maxTokensValue = Number(maxTokensText);
  const maxTokensInvalid = maxOutputTokens && maxTokensText !== ''
    && !(Number.isInteger(maxTokensValue) && maxTokensValue > 0);

  const open = (event: React.MouseEvent<HTMLElement>) => {
    setCreativityDraft(overrides?.temperature === undefined ? '' : String(overrides.temperature));
    setMaxTokensDraft(overrides?.maxTokens === undefined ? '' : String(overrides.maxTokens));
    setAnchor(event.currentTarget);
  };
  const apply = () => {
    if (creativityInvalid || maxTokensInvalid) return;
    setAnchor(null);
    onChange({
      temperature: creativity && creativityText !== '' ? creativityValue : undefined,
      maxTokens: maxOutputTokens && maxTokensText !== '' ? maxTokensValue : undefined,
    });
  };
  const reset = () => {
    setAnchor(null);
    onChange({ temperature: undefined, maxTokens: undefined });
  };

  const label = [
    overrides?.temperature === undefined ? null : `${t('models.modal.creativity')}: ${overrides.temperature}`,
    overrides?.maxTokens === undefined ? null : `${t('models.modal.maxOutputTokens')}: ${overrides.maxTokens}`,
  ].filter(Boolean).join(' · ') || t('chat.input.modelSettings');
  const sliderValue = creativity
    ? Math.min(creativity.max, Math.max(creativity.min, Number(creativityText === '' ? savedCreativity : creativityText) || 0))
    : 0;

  return (
    <>
      <Tooltip disableInteractive title={tooltip}>
        <span>
          <Chip
            data-testid="quickchat-params-chip"
            icon={<TuneIcon />}
            label={label}
            size={size}
            color={changed ? 'primary' : 'default'}
            variant={changed ? 'filled' : 'outlined'}
            onClick={open}
            disabled={disabled}
            aria-haspopup="dialog"
          />
        </span>
      </Tooltip>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': t('chat.input.modelSettings') } }}
      >
        <Box
          component="form"
          noValidate
          onSubmit={(event: React.FormEvent) => {
            event.preventDefault();
            event.stopPropagation();
            apply();
          }}
          sx={{ p: 2, width: 280 }}
        >
          <Typography variant="subtitle2" sx={{ mb: 1.5 }}>
            {t('chat.input.modelSettings')}
          </Typography>
          <Stack spacing={2}>
            {creativity && (
              <Box>
                <Slider
                  size="small"
                  value={sliderValue}
                  min={creativity.min}
                  max={creativity.max}
                  step={creativity.step}
                  onChange={(_event, value) => setCreativityDraft(String(value))}
                  aria-label={t('models.modal.creativity')}
                />
                <TextField
                  size="small"
                  fullWidth
                  label={t('models.modal.creativity')}
                  placeholder={`${t('chat.input.modelDefault')} (${savedCreativity})`}
                  value={creativityDraft}
                  onChange={(event) => setCreativityDraft(event.target.value)}
                  error={creativityInvalid}
                  helperText={creativityInvalid
                    ? t('chat.input.creativityRange', { min: creativity.min, max: creativity.max })
                    : undefined}
                  slotProps={{ inputLabel: { shrink: true }, htmlInput: { inputMode: 'decimal' } }}
                />
              </Box>
            )}
            {maxOutputTokens && (
              <TextField
                size="small"
                fullWidth
                label={t('models.modal.maxOutputTokens')}
                placeholder={model.maxTokens
                  ? `${t('chat.input.modelDefault')} (${model.maxTokens})`
                  : t('models.modal.providerDefault')}
                value={maxTokensDraft}
                onChange={(event) => setMaxTokensDraft(event.target.value)}
                error={maxTokensInvalid}
                helperText={maxTokensInvalid ? t('chat.input.maxTokensWhole') : undefined}
                slotProps={{ inputLabel: { shrink: true }, htmlInput: { inputMode: 'numeric' } }}
              />
            )}
            <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
              <Button size="small" onClick={reset} disabled={!changed} sx={{ textTransform: 'none' }}>
                {t('chat.input.resetModelSettings')}
              </Button>
              <Button
                type="submit"
                size="small"
                variant="contained"
                disabled={creativityInvalid || maxTokensInvalid}
                sx={{ textTransform: 'none' }}
              >
                {t('chat.input.apply')}
              </Button>
            </Stack>
          </Stack>
        </Box>
      </Popover>
    </>
  );
};

/**
 * The AI of a Quick Chat and its settings for this chat, in the composer's run
 * options row (on a phone in the run options sheet).
 */
export const QuickChatModelControls: React.FC<QuickChatModelControlsProps> = ({
  modelId,
  overrides,
  onChangeModel,
  onChangeOverrides,
  disabled = false,
  disabledReason,
  large = false,
  fullScreenPicker = false,
}) => {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerVisit, setPickerVisit] = useState(0);
  const [effortOpen, setEffortOpen] = useState(false);
  const models = useChatModels(`${modelId ?? ''}:${pickerVisit}`);
  useKeyChange(disabled, () => {
    setPickerOpen(false);
    setEffortOpen(false);
  });

  const activeModel = models.all.find((model) => model.id === modelId) ?? null;
  const { listed, loading: listingLoading } = useListedModel(activeModel, effortOpen);
  const capabilities = activeModel
    ? withListedCapabilities(
        getConversationModelCapabilities(activeModel, models.all),
        resolveModelAdapter(activeModel.provider, activeModel.adapter),
        listed,
      )
    : null;
  const active = sanitizeConversationModelOverrides(overrides, activeModel);

  const change = (patch: ConversationModelOverrides) => {
    onChangeOverrides(sanitizeConversationModelOverrides({ ...active, ...patch }, activeModel));
  };
  const levelLabel = (level: string) => MODEL_LEVEL_LABELS[level] ? t(MODEL_LEVEL_LABELS[level]) : level;
  const defaultLabel = (saved: string | undefined) => saved
    ? `${t('chat.input.modelDefault')} (${saved})`
    : t('chat.input.modelDefault');
  const tooltip = (text: string) => (disabled && disabledReason) || text;
  const size = large ? 'medium' : 'small';

  const modelPicker = useCardPicker<Model>('models', models.selectable);
  const pickModel = (pickedId: string) => {
    setPickerOpen(false);
    if (pickedId !== modelId) onChangeModel(pickedId);
  };
  const toModelCell = (model: Model): CardPickerItem => ({
    key: model.id,
    content: <ModelCard model={model} selectable selected={model.id === modelId} onSelect={pickModel} />,
  });
  const modelGroups: CardGroup<CardPickerItem>[] | null = modelPicker.groups
    ? modelPicker.groups.map((group) => ({ ...group, items: group.items.map(toModelCell) }))
    : null;

  const savedEffort = activeModel?.reasoningEffort;
  const effort = active?.reasoningEffort ?? savedEffort;
  const savedThinking = activeModel?.thinkingLevel;
  const thinking = active?.thinkingLevel ?? savedThinking;
  const tierLabel = (tier: string | undefined) => tier === 'priority'
    ? t('models.modal.priorityFaster')
    : t('models.modal.standard');

  return (
    <Box sx={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, maxWidth: '100%' }}>
      <Tooltip disableInteractive title={tooltip(t('chat.quick.changeModel'))}>
        <span>
          <Chip
            data-testid="quickchat-model-chip"
            icon={<SmartToyOutlinedIcon />}
            label={activeModel?.displayName || activeModel?.name
              || (models.loading ? t('chat.target.loadingModels') : t('chat.quick.pickModel'))}
            size={size}
            color="primary"
            variant="outlined"
            onClick={() => {
              setPickerVisit((visit) => visit + 1);
              setPickerOpen(true);
            }}
            disabled={disabled}
            aria-haspopup="dialog"
            sx={{ maxWidth: 220 }}
          />
        </span>
      </Tooltip>
      <CardPickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        fullScreen={fullScreenPicker}
        title={t('chat.quick.chooseModelTitle')}
        isLoading={models.loading}
        loadingMessage={t('chat.target.loadingModels')}
        emptyMessage={models.failed ? t('chat.target.modelsLoadFailed') : t('chat.quick.noModels')}
        searchable
        searchPlaceholder={t('models.searchPlaceholder')}
        searchTerm={modelPicker.searchTerm}
        onSearchChange={modelPicker.setSearchTerm}
        columns={{ xs: 12, sm: 6 }}
        items={modelPicker.items.map(toModelCell)}
        groups={modelGroups}
        collapsedKeys={modelPicker.collapsedKeys}
        onToggleGroup={modelPicker.toggleGroup}
      />

      {capabilities?.effortLevels && (
        <LevelMenu
          testId="quickchat-effort-chip"
          icon={<PsychologyOutlinedIcon />}
          tooltip={tooltip(t('models.modal.effort'))}
          label={`${t('models.modal.effort')}: ${effort ? levelLabel(effort) : t('chat.input.modelDefault')}`}
          defaultLabel={defaultLabel(savedEffort && levelLabel(savedEffort))}
          levels={capabilities.effortLevels.map((level) => ({ value: level, label: levelLabel(level) }))}
          selected={active?.reasoningEffort}
          onSelect={(reasoningEffort) => change({ reasoningEffort })}
          onOpenChange={setEffortOpen}
          loading={listingLoading}
          disabled={disabled}
          size={size}
        />
      )}
      {capabilities?.thinkingLevels && (
        <LevelMenu
          testId="quickchat-thinking-chip"
          icon={<PsychologyOutlinedIcon />}
          tooltip={tooltip(t('models.modal.thinkingLevel'))}
          label={`${t('models.modal.thinkingLevel')}: ${thinking ? levelLabel(thinking) : t('chat.input.modelDefault')}`}
          defaultLabel={defaultLabel(savedThinking && levelLabel(savedThinking))}
          levels={capabilities.thinkingLevels.map((level) => ({ value: level, label: levelLabel(level) }))}
          selected={active?.thinkingLevel}
          onSelect={(thinkingLevel) => change({ thinkingLevel })}
          disabled={disabled}
          size={size}
        />
      )}
      {capabilities?.priority && (
        <LevelMenu
          testId="quickchat-priority-chip"
          icon={<SpeedOutlinedIcon />}
          tooltip={tooltip(t('models.modal.priority'))}
          label={tierLabel(active?.serviceTier ?? activeModel?.serviceTier)}
          defaultLabel={defaultLabel(tierLabel(activeModel?.serviceTier))}
          levels={(['default', 'priority'] as const).map((tier) => ({ value: tier, label: tierLabel(tier) }))}
          selected={active?.serviceTier}
          onSelect={(serviceTier) => change({ serviceTier })}
          disabled={disabled}
          size={size}
        />
      )}
      {activeModel && capabilities && (capabilities.creativity || capabilities.maxOutputTokens) && (
        <ParametersMenu
          capabilities={capabilities}
          model={activeModel}
          overrides={active}
          onChange={change}
          tooltip={tooltip(t('chat.input.modelSettings'))}
          disabled={disabled}
          size={size}
        />
      )}
    </Box>
  );
};

export default QuickChatModelControls;
