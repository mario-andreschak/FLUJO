'use client';

import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import { Box, Stack, Typography } from '@mui/material';
import { QuietButton, Section } from '@/frontend/components/ui';
import { useAllowance } from '@/frontend/contexts/AllowanceContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { tightestLimit, type ModelAllowance } from '@/shared/types/model/allowance';
import { distinctNames } from '@/utils/shared/distinctNames';
import LeftBar from './LeftBar';
import type { usePlanWords } from './usePlanWords';

const HELP = {
  'usage-permission': 'models.allowance.setupTokenHelp',
  'rate-limited': 'models.allowance.rateLimitHelp',
  unsupported: 'models.allowance.notReadableHelp',
} as const;

export interface PlanLimitsProps {
  plan: ModelAllowance;
  /** The AI models that share the plan. */
  models: readonly ModelAllowance[];
  words: ReturnType<typeof usePlanWords>;
}

/** Every limit of one plan, or why FLUJO knows none. */
export default function PlanLimits({ plan, models, words }: PlanLimitsProps) {
  const { t, formatDate } = useI18n();
  const { loading, refresh } = useAllowance();
  const { reason, observedAt } = plan;
  const known = reason && reason in HELP ? HELP[reason as keyof typeof HELP] : undefined;
  const help = known ?? (plan.refreshFailed || !tightestLimit(plan) ? 'models.allowance.failed' as const : undefined);
  const names = distinctNames(models.map(({ modelId, modelName }) => ({ id: modelId, name: modelName ?? modelId })), ({ name }) => name);

  return (
    <Stack spacing={3}>
      {help && <Typography>{t(help)}</Typography>}
      {plan.windows.length > 0 && (
        <Stack component="ul" spacing={2} aria-label={t('usage.plan.limits')} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {plan.windows.map(limit => (
            <li key={`${limit.id}:${limit.modelFamily ?? ''}`}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 2 }}>
                <Typography sx={{ fontWeight: 570 }}>{words.windowName(limit.label)}{limit.modelFamily ? ` (${limit.modelFamily})` : ''}</Typography>
                <Typography>{limit.remainingPercent === null ? t('models.allowance.unknown') : words.left(limit.remainingPercent)}</Typography>
              </Box>
              <LeftBar percent={limit.remainingPercent ?? 0} />
              <Typography variant="body2" color="textSecondary">{words.fullAgain(limit)}</Typography>
            </li>
          ))}
        </Stack>
      )}
      <Section title={t('usage.plan.models')}>
        <Typography>{[...names.values()].join(', ')}</Typography>
      </Section>
      {plan.source === 'claude-rate-limit-event' && <Typography variant="body2" color="textSecondary">{t('models.allowance.rateLimitSource')}</Typography>}
      <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        {reason !== 'unsupported' && (
          <QuietButton size="small" loading={loading} onClick={() => void refresh(models.map(({ modelId }) => modelId))}>{t('models.allowance.refresh')}</QuietButton>
        )}
        {plan.provider === 'claude' && (
          <QuietButton size="small" endIcon={<OpenInNewRounded />} href="https://claude.ai/settings/usage" target="_blank" rel="noopener noreferrer">{t('models.allowance.providerUsage')}</QuietButton>
        )}
        {observedAt && (
          <Typography variant="body2" color="textSecondary" title={formatDate(observedAt, { dateStyle: 'medium', timeStyle: 'short' })}>
            {t('models.allowance.lastChecked', { time: words.relativeTime(observedAt) })}
          </Typography>
        )}
      </Stack>
    </Stack>
  );
}
