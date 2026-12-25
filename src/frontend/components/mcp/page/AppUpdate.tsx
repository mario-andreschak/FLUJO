'use client';

import { Box, Stack, Typography } from '@mui/material';
import { MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { useAppUpdate } from './useAppUpdate';

export type Updating = ReturnType<typeof useAppUpdate>;

/** A newer version is there. */
export default function AppUpdate({ updating: { found: { value: info } }, onUpdate }: { updating: Updating; onUpdate: () => void }) {
  const { t, formatList } = useI18n();
  if (!info?.updateAvailable) return null;
  return (
    <Stack component="section" aria-label={t('apps.update.ready')} spacing={1} sx={{ alignItems: 'flex-start' }}>
      <Typography>{t('apps.update.ready')}</Typography>
      {info.news.length > 0 && (
        <Box component="ul" sx={{ m: 0, pl: 3 }}>
          {info.news.map((message, at) => <Typography component="li" variant="body2" color="textSecondary" key={at} sx={{ overflowWrap: 'anywhere' }}>{message}</Typography>)}
        </Box>
      )}
      {info.hasLocalChanges && <Typography variant="body2">{t('apps.update.ownChanges', { files: formatList(info.dirtyFiles) })}</Typography>}
      <MainButton onClick={onUpdate}>{t('apps.update.now')}</MainButton>
    </Stack>
  );
}
