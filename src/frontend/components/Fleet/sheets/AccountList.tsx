'use client';

import { useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetProviderAccountView } from '@/shared/types/fleet';
import { PROVIDER_NAMES } from '../fleetText';
import type { PageParts } from '../page/pageParts';
import AccountForm from './AccountForm';
import AccountRow from './AccountRow';

export const accountsLeft = (accounts: readonly FleetProviderAccountView[], page: PageParts) =>
  accounts.filter(({ accountId }) => !page.unlessUndone.isDone(`account:${accountId}`));

/** The accounts FLUJO rents machines with: check, remove, or link another. */
export default function AccountList({ accounts, page, onChanged }: {
  accounts: readonly FleetProviderAccountView[];
  page: PageParts;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [isAdding, setIsAdding] = useState(false);
  const shown = accountsLeft(accounts, page);
  return (
    <Stack spacing={2}>
      {isAdding && shown.length > 0 && (
        <Box><QuietButton startIcon={<ArrowBackRounded />} sx={{ ml: -1 }} onClick={() => setIsAdding(false)}>{t('ui.back')}</QuietButton></Box>
      )}
      <Typography color="textSecondary">{t('fleet.accounts.intro')}</Typography>
      {shown.length > 0 && (
        <Box component="ul" aria-label={t('fleet.accounts.listLabel')} sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
          {shown.map((account) => <AccountRow key={account.accountId} account={account} page={page} onChanged={onChanged} />)}
        </Box>
      )}
      {isAdding || shown.length === 0 ? (
        <AccountForm
          actions={page.actions}
          onSaved={({ provider }) => {
            page.say(t('fleet.account.linked', { provider: PROVIDER_NAMES[provider] }));
            setIsAdding(false);
            void onChanged();
          }}
        />
      ) : (
        <Box><QuietButton sx={{ ml: -1 }} onClick={() => setIsAdding(true)}>{t('fleet.accounts.add')}</QuietButton></Box>
      )}
    </Stack>
  );
}
