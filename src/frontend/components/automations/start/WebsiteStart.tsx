'use client';

import { Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UrlWatchTriggerConfig } from '@/shared/types/plannedExecution';
import HowOften from './HowOften';

interface WebsiteStartProps {
  config: UrlWatchTriggerConfig;
  onChange: (config: UrlWatchTriggerConfig) => void;
}

/** Which website, and how often FLUJO looks at it. */
export default function WebsiteStart({ config, onChange }: WebsiteStartProps) {
  const { t } = useI18n();
  return (
    <Stack spacing={1.5}>
      <Field type="url" label={t('automations.start.website')} placeholder="https://example.com" value={config.url} onChange={event => onChange({ ...config, url: event.target.value })} />
      <HowOften timetable={{ cron: config.cron, timezone: config.timezone }} onChange={({ cron, timezone }) => onChange({ ...config, cron, timezone })} />
      <Typography variant="body2" color="textSecondary">{t('automations.start.websiteHelp')}</Typography>
    </Stack>
  );
}
