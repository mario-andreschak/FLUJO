'use client';

import { FormControlLabel, IconButton, MenuItem, Stack, Switch, Typography } from '@mui/material';
import ArrowDownwardRounded from '@mui/icons-material/ArrowDownwardRounded';
import ArrowUpwardRounded from '@mui/icons-material/ArrowUpwardRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { GuidanceField } from '@/frontend/components/models/GuidanceField';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, Fold, NumberField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStateFromProp } from '@/frontend/hooks/useResetOnChange';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { DEFAULT_FALLBACK_TRIGGERS, MAX_FALLBACK_MODELS, validateFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { distinctModelNames } from '@/utils/shared/distinctNames';

const PROGRAM_NAME = /^policy\/[a-z0-9][a-z0-9_-]{0,63}$/;

/** Saved when the person is done with it: programs ask for this name, so no half one is ever there. */
function NameForPrograms({ name, onChange }: { name: string; onChange: (changes: ModelChanges) => void }) {
  const { t } = useI18n();
  const [text, setText] = useStateFromProp(name.replace(/^policy\//, ''));
  const typed = `policy/${text}`;
  const save = () => { if (typed !== name && PROGRAM_NAME.test(typed)) onChange({ name: typed }); };
  return (
    <Field
      name="name"
      label={t('aiModels.order.forPrograms')}
      help={t('aiModels.order.forProgramsHelp', { name })}
      error={PROGRAM_NAME.test(typed) ? undefined : t('aiModels.order.forProgramsWrong')}
      value={text}
      onChange={event => setText(event.target.value)}
      onBlur={save}
      onKeyDown={event => { if (event.key === 'Enter') save(); }}
    />
  );
}

/** "First this, then that": the AIs in their order, and when the next one answers. */
export default function OrderSettings({ model, models, isOpen, onOpen, onChange }: {
  model: Model & { fallbackPolicy: NonNullable<Model['fallbackPolicy']> };
  models: readonly Model[];
  isOpen: boolean;
  onOpen: (open: boolean) => void;
  onChange: (changes: ModelChanges) => void;
}) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const policy = model.fallbackPolicy;
  const { modelIds } = policy;
  useHasControl('displayName', 'fallbackPolicy', isOpen && 'guidance', isOpen && 'name');
  const names = distinctModelNames(models);
  const triggers = policy.triggers ?? DEFAULT_FALLBACK_TRIGGERS;
  const change = (changes: Partial<typeof policy>) => onChange({ fallbackPolicy: { ...policy, ...changes } });
  const order = (ids: string[]) => change({ modelIds: ids });
  const swap = (index: number, other: number) => {
    const next = [...modelIds];
    [next[index], next[other]] = [next[other], next[index]];
    order(next);
  };
  const others = models.filter(item => !modelIds.includes(item.id)
    && !validateFallbackPolicy({ ...model, fallbackPolicy: { modelIds: [modelIds[0], item.id] } }, [...models], { savedMembers: modelIds }));

  return (
    <Stack spacing={2}>
      <Field
        name="displayName"
        label={t('aiModels.name.label')}
        value={model.displayName ?? ''}
        placeholder={model.name}
        onChange={event => onChange({ displayName: event.target.value || null })}
      />
      <div>
        <Typography component="h3" sx={{ fontWeight: 570 }}>{t('aiModels.order.label')}</Typography>
        <Typography variant="body2" color="textSecondary">{t('aiModels.order.help')}</Typography>
        <Stack component="ol" sx={{ listStyle: 'none', m: 0, p: 0, mt: 1 }}>
          {modelIds.map((id, index) => {
            const name = names.get(id) ?? t('aiModels.order.gone');
            return (
              <Stack key={id} component="li" direction="row" spacing={0.5} sx={{ alignItems: 'center', minHeight: 44, borderBottom: 1, borderColor: 'divider' }}>
                <Typography color="textSecondary" sx={{ width: 24 }}>{index + 1}</Typography>
                <Typography sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{name}</Typography>
                {!isLookOnly && index > 0 && (
                  <IconButton aria-label={t('aiModels.order.up', { name })} onClick={() => swap(index, index - 1)}><ArrowUpwardRounded fontSize="small" /></IconButton>
                )}
                {!isLookOnly && index < modelIds.length - 1 && (
                  <IconButton aria-label={t('aiModels.order.down', { name })} onClick={() => swap(index, index + 1)}><ArrowDownwardRounded fontSize="small" /></IconButton>
                )}
                {!isLookOnly && modelIds.length > 2 && (
                  <IconButton aria-label={t('aiModels.order.remove', { name })} onClick={() => order(modelIds.filter(item => item !== id))}><CloseRounded fontSize="small" /></IconButton>
                )}
              </Stack>
            );
          })}
        </Stack>
      </div>
      {others.length > 0 && modelIds.length < MAX_FALLBACK_MODELS && (
        <Field select name="addToOrder" label={t('aiModels.order.add')} value="" onChange={event => order([...modelIds, event.target.value])}>
          {others.map(other => <MenuItem key={other.id} value={other.id}>{names.get(other.id)}</MenuItem>)}
        </Field>
      )}
      <Fold title={t('aiModels.details.technical')} open={isOpen} onToggle={onOpen}>
        <Stack spacing={2}>
          <div role="group" aria-label={t('aiModels.order.when')}>
            <Typography component="h4" sx={{ fontWeight: 570 }}>{t('aiModels.order.when')}</Typography>
            <Typography variant="body2" color="textSecondary">{t('aiModels.order.whenHelp')}</Typography>
            {DEFAULT_FALLBACK_TRIGGERS.map(trigger => (
              <FormControlLabel
                key={trigger}
                sx={{ display: 'flex' }}
                label={t(`aiModels.order.when.${trigger}`)}
                control={(
                  <Switch
                    checked={triggers.includes(trigger)}
                    onChange={(_event, isOn) => {
                      const next = isOn ? [...triggers, trigger] : triggers.filter(item => item !== trigger);
                      if (next.length) change({ triggers: next });
                    }}
                  />
                )}
              />
            ))}
          </div>
          <NumberField
            name="cooldownSeconds"
            label={t('aiModels.order.pause')}
            help={t('aiModels.order.pauseHelp')}
            wrong={t('aiModels.order.pauseRange')}
            isWhole
            min={0}
            max={3600}
            value={policy.cooldownSeconds ?? 60}
            onNumber={value => change({ cooldownSeconds: value ?? undefined })}
          />
          <GuidanceField draft={model} models={models} value={model.guidance} onChange={guidance => onChange({ guidance })} />
          <Typography variant="body2" color="textSecondary">{t('aiModels.order.limits')}</Typography>
          <NameForPrograms name={model.name} onChange={onChange} />
        </Stack>
      </Fold>
    </Stack>
  );
}
