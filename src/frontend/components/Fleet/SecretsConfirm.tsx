'use client';

import React from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Stack, Typography } from '@mui/material';
import KeyRounded from '@mui/icons-material/KeyRounded';
import type { FleetCopyItem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isRepeatClick } from '@/frontend/utils/repeatClick';
import { sameItem, type LocalItems } from './CopyPicker';

/** What travels when "Include keys and passwords" is on: names only, grouped the way the person thinks of them. */
export interface SecretsTravel {
  models: string[];
  tools: string[];
  logins: string[];
}

/** The picked items that carry keys, passwords or sign-ins (agents never do). */
export function secretsToSend(chosen: FleetCopyItem[], items: LocalItems | null): SecretsTravel {
  const names = (list: LocalItems['models'] | undefined) => (list ?? [])
    .filter((entry) => chosen.some((item) => sameItem(item, entry.item)))
    .map((entry) => entry.label);
  const logins = chosen.filter((item) => item.kind === 'login');
  return {
    models: names(items?.models),
    tools: names(items?.tools),
    logins: logins.map((item) => items?.logins.find((entry) => sameItem(entry.item, item))?.label ?? item.id),
  };
}

export const travelsAnything = (travel: SecretsTravel) => travel.models.length + travel.tools.length + travel.logins.length > 0;

/** The items to send when the person chose to copy without keys and passwords: sign-ins only travel with them. */
export const withoutSecrets = (chosen: FleetCopyItem[]) => chosen.filter((item) => item.kind !== 'login');

export interface SecretsConfirmProps {
  open: boolean;
  machineName: string;
  travel: SecretsTravel;
  onSend: () => void;
  onWithout: () => void;
  onCancel: () => void;
}

/** Asks, in plain words, before keys, passwords and sign-ins leave this machine. */
export default function SecretsConfirm({ open, machineName, travel, onSend, onWithout, onCancel }: SecretsConfirmProps) {
  const { t, formatList } = useI18n();
  const lines = [
    travel.models.length ? t('fleet.copy.secretsModels', { list: formatList(travel.models) }) : null,
    travel.tools.length ? t('fleet.copy.secretsTools', { list: formatList(travel.tools) }) : null,
    travel.logins.length ? t('fleet.copy.secretsLogins', { list: formatList(travel.logins) }) : null,
  ].filter((line): line is string => Boolean(line));
  return (
    <Dialog open={open} onClose={onCancel} maxWidth="sm" fullWidth aria-labelledby="fleet-secrets-title" data-testid="fleet-secrets-confirm">
      <DialogTitle id="fleet-secrets-title" sx={{ fontWeight: 750, display: 'flex', alignItems: 'center', gap: 1 }}>
        <KeyRounded color="warning" />
        {t('fleet.copy.secretsTitle', { name: machineName })}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={1.25}>
          <DialogContentText>{t('fleet.copy.secretsIntro', { name: machineName })}</DialogContentText>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {lines.map((line) => <Typography component="li" variant="body2" key={line} sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>{line}</Typography>)}
          </Box>
          <Typography variant="body2" color="text.secondary">{t('fleet.copy.secretsAfter', { name: machineName })}</Typography>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: 'wrap', gap: 1 }}>
        <Button onClick={onCancel} autoFocus>{t('fleet.common.cancel')}</Button>
        <Button variant="outlined" onClick={onWithout}>{t('fleet.copy.secretsWithout')}</Button>
        <Button variant="contained" color="warning" onClick={(event) => { if (!isRepeatClick(event)) onSend(); }}>{t('fleet.copy.secretsSend')}</Button>
      </DialogActions>
    </Dialog>
  );
}
