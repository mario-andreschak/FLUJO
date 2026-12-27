'use client';

import { Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { PackageTriggerInfo } from '@/shared/types/package/install';

const STARTS: Partial<Record<string, TranslationKey>> = {
  schedule: 'packages.install.starts.schedule',
  webhook: 'packages.install.starts.webhook',
  'file-watch': 'packages.install.starts.file-watch',
  'mcp-poll': 'packages.install.starts.mcp-poll',
  'mcp-event': 'packages.install.starts.mcp-event',
  'url-watch': 'packages.install.starts.url-watch',
  'flow-event': 'packages.install.starts.flow-event',
};

/** The automations of a package: what starts them and which agent or AI does the work. */
export default function InsideAutomations({ automations, nameOf }: { automations: PackageTriggerInfo[]; nameOf: (key: string) => string }) {
  const { t } = useI18n();
  return automations.map(({ key, triggerType, flowName, modelName, details }) => {
    const starts = STARTS[triggerType];
    const worker = flowName ?? modelName;
    return (
      <Stack key={key} spacing={0.25} sx={{ py: 1 }}>
        <Typography sx={{ fontWeight: 'fontWeightMedium', overflowWrap: 'anywhere' }}>{nameOf(key)}</Typography>
        <Typography variant="body2" color="textSecondary">
          {[starts && t(starts), worker && t('packages.install.runsFlow', { name: worker })].filter(Boolean).join(' · ')}
        </Typography>
        {details.length > 0 && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{details.map(({ label, value }) => `${label}: ${value}`).join(', ')}</Typography>}
      </Stack>
    );
  });
}
