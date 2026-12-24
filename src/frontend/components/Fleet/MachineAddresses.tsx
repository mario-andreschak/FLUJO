'use client';

import React, { useId } from 'react';
import { Alert, Box, Chip, Stack, Typography } from '@mui/material';
import type { FleetRouteView } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FleetProblemAlert from './FleetProblemAlert';
import { ADDRESS_KIND_KEYS, ADDRESS_STATE_KEYS, lastUsedAddress, relativeTime } from './fleetText';

const STATE_TONES: Record<FleetRouteView['state'], 'success' | 'warning' | 'error' | 'default'> = {
  verified: 'success',
  mismatch: 'warning',
  failed: 'error',
  unchecked: 'default',
};

/** Every address this FLUJO knows for a linked machine: whether it worked when last tried, and which one it used last. */
export default function MachineAddresses({ routes, notEncrypted }: {
  routes: FleetRouteView[];
  /** Why calls on the home network are not encrypted, when they are not. */
  notEncrypted?: string;
}) {
  const { t, localeInfo, formatNumber } = useI18n();
  const used = lastUsedAddress(routes);
  const titleId = useId();
  return (
    <Box component="section" aria-labelledby={titleId} data-testid="fleet-machine-addresses">
      <Typography id={titleId} variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.address.title')}</Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>{t('fleet.address.help')}</Typography>
      {notEncrypted && <Alert severity="info" sx={{ mb: 1 }}>{notEncrypted}</Alert>}
      <Stack component="ul" spacing={1} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {routes.map((route) => {
          const when = route.answeredAt ?? route.checkedAt;
          return (
            <Box component="li" key={route.address} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, px: 1.25, py: 1 }}>
              <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography variant="body2" sx={{ fontFamily: 'var(--font-geist-mono, monospace)', fontSize: '0.78rem', overflowWrap: 'anywhere', flex: '1 1 160px' }}>
                  {route.address}
                </Typography>
                <Chip size="small" color={STATE_TONES[route.state]} label={t(ADDRESS_STATE_KEYS[route.state])} />
                {route.address === used && <Chip size="small" variant="outlined" color="primary" label={t('fleet.address.usedLast')} />}
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                {[
                  t(ADDRESS_KIND_KEYS[route.kind]),
                  route.kind === 'network' ? t(route.address.startsWith('https:') ? 'fleet.address.encrypted' : 'fleet.address.notEncrypted') : null,
                  when ? t('fleet.address.when', { when: relativeTime(when, localeInfo.languageTag, t) }) : null,
                  route.ms !== undefined && route.state === 'verified' ? t('fleet.address.ms', { ms: formatNumber(route.ms) }) : null,
                ].filter(Boolean).join(' · ')}
              </Typography>
              {route.problem && route.state !== 'verified' && (
                <Box sx={{ mt: 0.75 }}><FleetProblemAlert problem={route.problem} dense /></Box>
              )}
            </Box>
          );
        })}
      </Stack>
    </Box>
  );
}
