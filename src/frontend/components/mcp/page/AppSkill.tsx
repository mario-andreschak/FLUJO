'use client';

import { Alert, Stack, Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** One skill of an app: what loading it means, and the button for the open chat. */
export default function AppSkill({ hasChat, isInChat, cannotCheck, onLoad }: {
  hasChat: boolean;
  isInChat: boolean;
  /** What it says can change at any time, so FLUJO cannot check it and does not load it. */
  cannotCheck: boolean;
  onLoad: () => Promise<void>;
}) {
  const { t } = useI18n();
  const loading = useDoing();
  if (isInChat) return <Typography role="status" color="textSecondary">{t('apps.skill.inChat')}</Typography>;
  if (cannotCheck) return <Typography color="textSecondary">{t('apps.skill.cannotCheck')}</Typography>;
  return (
    <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
      <Typography variant="body2" color="textSecondary">{t(hasChat ? 'apps.skill.about' : 'apps.skill.noChat')}</Typography>
      {hasChat && <QuietButton sx={{ ml: -1.5 }} loading={loading.isBusy} onClick={() => void loading.run(onLoad)}>{t('apps.skill.load')}</QuietButton>}
      {loading.failed !== undefined && <Alert severity="error"><Reason says={t('apps.skill.failed')}>{loading.failed}</Reason></Alert>}
    </Stack>
  );
}
