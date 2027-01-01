'use client';

import { useState } from 'react';
import { MenuItem, Stack } from '@mui/material';
import { MODEL_LEVEL_LABELS } from '@/frontend/components/models/levelLabels';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isA2AModel } from '@/shared/a2aModels';
import { isFleetModel } from '@/shared/fleetModels';
import { withListedCapabilities } from '@/shared/types/model/listedCapabilities';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { isOwnerCredentialBoundModel } from '@/shared/types/model/model';
import { standInsOf, validateStandIn } from '@/shared/types/model/standIn';
import { resolveModelAdapter, type ModelConfigurationCapabilities } from '@/shared/types/model/provider';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { compareNames } from '@/utils/shared/compareNames';
import { nameOfModel } from './modelOrder';
import { listedModel, useListedModels } from './useListedModels';

const standInHelp = (model: Model) => {
  if (isA2AModel(model)) return 'aiModels.standIn.helpAgent';
  return isFleetModel(model) ? 'aiModels.standIn.helpMachine' : 'aiModels.standIn.help';
};

function Thinking({ model, capabilities, onChange }: {
  model: Model;
  capabilities: ModelConfigurationCapabilities;
  onChange: (changes: ModelChanges) => void;
}) {
  const { t } = useI18n();
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  const [isOpen, setIsOpen] = useState(false);
  const [wasOpened, setWasOpened] = useState(false);
  const hasItsOwnList = adapter === 'codex-cli' || adapter === 'antigravity-cli';
  const { listed } = useListedModels(model, { wanted: hasItsOwnList && wasOpened, keyIsMissing: !model.ApiKey });
  const narrowed = withListedCapabilities(capabilities, adapter, listedModel(listed, model.name));
  const field = narrowed.thinkingLevels ? 'thinkingLevel' : 'reasoningEffort';
  const levels: readonly string[] = narrowed.thinkingLevels ?? narrowed.effortLevels ?? [];
  const chosen = model[field] ?? '';
  useHasControl(levels.length > 0 && field);
  if (!levels.length) return null;
  const shown = chosen && !levels.includes(chosen) ? [chosen, ...levels] : levels;
  return (
    <Field
      select
      name={field}
      label={t('aiModels.thinking.label')}
      help={t('aiModels.thinking.help')}
      value={chosen}
      onChange={event => onChange({ [field]: event.target.value || null })}
      slotProps={{ select: {
        open: isOpen,
        onOpen: () => { setIsOpen(true); setWasOpened(true); },
        onClose: () => setIsOpen(false),
        displayEmpty: true,
      } }}
    >
      <MenuItem value="">{t('aiModels.thinking.itself')}</MenuItem>
      {shown.map(level => (
        <MenuItem key={level} value={level}>{level in MODEL_LEVEL_LABELS ? t(MODEL_LEVEL_LABELS[level]) : level}</MenuItem>
      ))}
    </Field>
  );
}

const NOBODY = 'nobody';

/** The three things about an AI most people want to choose. */
export default function MainSettings({ model, models, capabilities, onChange }: {
  model: Model;
  models: readonly Model[];
  capabilities: ModelConfigurationCapabilities;
  onChange: (changes: ModelChanges) => void;
}) {
  const { t, formatList } = useI18n();
  const others = models.filter(({ id }) => id !== model.id && !validateStandIn({ ...model, standInId: id }, models));
  const standIn = others.find(({ id }) => id === model.standInId);
  const { standIns, isCircle } = standInsOf(model, models);
  const hasStandIn = others.length > 0 && !isOwnerCredentialBoundModel(model);
  useHasControl('displayName', hasStandIn && 'standInId');
  const circle = isCircle ? t('agentBuild.cannot.circle', { names: formatList([model, ...standIns].map(nameOfModel)) }) : undefined;
  return (
    <Stack spacing={2}>
      <Field
        name="displayName"
        label={t('aiModels.name.label')}
        value={model.displayName ?? ''}
        placeholder={model.name}
        onChange={event => onChange({ displayName: event.target.value || null })}
      />
      <Thinking model={model} capabilities={capabilities} onChange={onChange} />
      {hasStandIn && (
        <Field
          select
          name="standInId"
          label={t('aiModels.standIn.label')}
          help={circle ? <><strong>{circle}</strong> {t(standInHelp(model))}</> : t(standInHelp(model))}
          value={standIn?.id ?? NOBODY}
          onChange={event => onChange({ standInId: event.target.value === NOBODY ? null : event.target.value })}
        >
          <MenuItem value={NOBODY}>{t('aiModels.standIn.nobody')}</MenuItem>
          {[...distinctModelNames(others)].toSorted(([, a], [, b]) => compareNames(a, b)).map(([id, name]) => (
            <MenuItem key={id} value={id}>{t('aiModels.standIn.use', { name })}</MenuItem>
          ))}
        </Field>
      )}
    </Stack>
  );
}
