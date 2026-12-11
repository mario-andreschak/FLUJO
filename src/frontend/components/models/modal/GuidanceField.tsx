'use client';

import { Alert, Box, Button, FormControl, InputLabel, MenuItem, Select, Typography } from '@mui/material';
import type { Model } from '@/shared/types/model';
import { GUIDANCE_CHOICES, resolveModelGuidance, type GuidanceChoice, type GuidanceReason } from '@/shared/types/model/guidance';
import { useI18n } from '@/frontend/contexts/I18nContext';

type Translate = ReturnType<typeof useI18n>['t'];

/** "not measured for this model yet", "measured on 2026-12-12", … */
export function guidanceReasonText(t: Translate, reason: GuidanceReason, models: readonly Model[] = []): string {
  switch (reason.kind) {
    case 'choice':
    case 'comparison': return t('models.modal.guidance.reason.choice');
    case 'policyMember': {
      const member = models.find((item) => item.id === reason.modelId);
      return t('models.modal.guidance.reason.policyMember', { model: member?.displayName || member?.name || reason.modelId });
    }
    case 'ownServer': return t('models.modal.guidance.reason.ownServer');
    case 'smallModel': return t('models.modal.guidance.reason.smallModel');
    case 'belowMeasuredEffort': return t('models.modal.guidance.reason.belowMeasuredEffort', { date: reason.evidence.run.date });
    case 'measured': return t('models.modal.guidance.reason.measured', { date: reason.evidence.run.date });
    case 'newerVersion': return t('models.modal.guidance.reason.newerVersion', { date: reason.evidence.run.date });
    case 'covered': return t('models.modal.guidance.reason.covered', { date: reason.evidence.run.date });
    case 'notMeasured': return t('models.modal.guidance.reason.notMeasured');
  }
}

/**
 * The model's guidance choice, and what Automatic gives it and why (#1701).
 * `draft` is the model as the form holds it; `models` lets a fallback policy
 * name its most careful member.
 */
export function GuidanceField({ draft, models = [], value, onChange, disabled }: {
  draft: Model;
  models?: readonly Model[];
  value: GuidanceChoice | undefined;
  onChange: (value: GuidanceChoice) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const automatic = resolveModelGuidance({ ...draft, guidance: undefined }, models);
  return (
    <FormControl fullWidth margin="dense">
      <InputLabel id="model-guidance-label">{t('models.modal.guidance.label')}</InputLabel>
      <Select
        name="guidance"
        labelId="model-guidance-label"
        label={t('models.modal.guidance.label')}
        value={value ?? 'automatic'}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as GuidanceChoice)}
      >
        {GUIDANCE_CHOICES.map((choice) => (
          <MenuItem key={choice} value={choice}>{t(`models.modal.guidance.${choice}`)}</MenuItem>
        ))}
      </Select>
      <Typography variant="caption" sx={{ mt: 0.5, ml: 1.75 }}>
        {t('models.modal.guidance.current', {
          choice: t('models.modal.guidance.automatic'),
          level: t(`models.modal.guidance.${automatic.level}`),
          reason: guidanceReasonText(t, automatic.reason, models),
        })}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ ml: 1.75 }}>
        {t('models.modal.guidance.help')}
      </Typography>
    </FormControl>
  );
}

/**
 * A reasoning pattern saved on the model by an older FLUJO. No screen set it
 * any more, so it can only be read and removed here (#1701).
 */
export function ReasoningPatternNotice({ pattern, onRemove, disabled }: {
  pattern: string | undefined;
  onRemove: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  if (!pattern?.trim()) return null;
  return (
    <Box role="group" aria-label={t('models.modal.reasoningPattern.label')} sx={{ mt: 1.5 }}>
      <Typography variant="subtitle2">{t('models.modal.reasoningPattern.label')}</Typography>
      <Typography variant="body2" sx={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word', my: 0.5 }}>
        {pattern}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {t('models.modal.reasoningPattern.help')}
      </Typography>
      <Alert severity="warning" sx={{ mt: 1 }}
        action={<Button color="inherit" size="small" disabled={disabled} onClick={onRemove}>{t('models.modal.reasoningPattern.remove')}</Button>}>
        {t('models.modal.reasoningPattern.warning')}
      </Alert>
    </Box>
  );
}
