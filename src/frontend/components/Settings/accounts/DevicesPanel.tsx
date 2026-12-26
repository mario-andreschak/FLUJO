'use client';

import { Box, Stack, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { SignedInDevice } from '@/shared/types/accounts';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

/** Where the person is signed in. The device this page is open on has its "Sign out" above. */
export default function DevicesPanel() {
  const { t, formatDate } = useI18n();
  const { value, readAgain } = useReading<{ devices: SignedInDevice[] }>('/api/accounts/devices');
  const { busy, notice, send } = useAccountRequest();
  if (!value) return null;
  const signOut = async (which: { id: string } | { others: true }) => {
    await send('/api/accounts/devices', 'DELETE', which);
    await readAgain();
  };
  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('people.devices.title')}</Typography>
      <Typography variant="body2" color="textSecondary">{t('people.devices.about')}</Typography>
      <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, m: 0 }}>
        {value.devices.map(({ id, device = t('people.devices.unknown'), usedAt, isThis }) => (
          <Box component="li" key={id} sx={{ display: 'flex', alignItems: 'center', columnGap: 2, flexWrap: 'wrap', minHeight: 44 }}>
            <Typography sx={{ fontWeight: 600 }}>{device}</Typography>
            <Typography variant="body2" color="textSecondary">
              {isThis ? t('people.devices.this') : t('people.devices.used', { date: formatDate(usedAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
            </Typography>
            {!isThis && (
              <QuietButton disabled={busy} aria-label={t('people.devices.signOutOf', { device })} onClick={() => void signOut({ id })}>{t('settings.users.signedIn.signOut')}</QuietButton>
            )}
          </Box>
        ))}
      </Stack>
      {value.devices.filter(({ isThis }) => !isThis).length > 1 && (
        <QuietButton disabled={busy} sx={{ alignSelf: 'flex-start' }} onClick={() => void signOut({ others: true })}>{t('people.devices.signOutOthers')}</QuietButton>
      )}
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
