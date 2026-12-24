'use client';

import { Alert, List, Stack, Typography } from '@mui/material';
import { ItemRow, StatusLabel, type StatusState } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetRouteView } from '@/shared/types/fleet';
import FleetProblemAlert from './FleetProblemAlert';
import { ADDRESS_KIND_KEYS, ADDRESS_STATE_KEYS, lastUsedAddress, relativeTime } from './fleetText';

const STATES: Record<FleetRouteView['state'], StatusState> = { verified: 'done', mismatch: 'failed', failed: 'failed', unchecked: 'paused' };

/** Every address of a machine: whether it worked when last tried, and which one was used last. */
export default function MachineAddresses({ routes, notEncrypted }: {
  routes: FleetRouteView[];
  /** Why calls on the home network are not encrypted, when they are not. */
  notEncrypted?: string;
}) {
  const { t, localeInfo, formatNumber } = useI18n();
  const used = lastUsedAddress(routes);
  return (
    <Stack spacing={1} data-testid="fleet-machine-addresses">
      <Typography variant="body2" color="textSecondary">{t('fleet.address.help')}</Typography>
      {notEncrypted && <Alert severity="info">{notEncrypted}</Alert>}
      <List disablePadding sx={{ mx: -1 }}>
        {routes.map((route) => {
          const when = route.answeredAt ?? route.checkedAt;
          return (
            <li key={route.address}>
              <ItemRow
                primary={route.address}
                secondary={[
                  t(ADDRESS_KIND_KEYS[route.kind]),
                  route.address === used && t('fleet.address.usedLast'),
                  route.kind === 'network' && t(route.address.startsWith('https:') ? 'fleet.address.encrypted' : 'fleet.address.notEncrypted'),
                  when && t('fleet.address.when', { when: relativeTime(when, localeInfo.languageTag, t) }),
                  route.ms !== undefined && route.state === 'verified' && t('fleet.address.ms', { ms: formatNumber(route.ms) }),
                ].filter(Boolean).join(' · ')}
                state={<StatusLabel state={STATES[route.state]} label={t(ADDRESS_STATE_KEYS[route.state])} />}
              />
              {route.problem && route.state !== 'verified' && <FleetProblemAlert problem={route.problem} dense />}
            </li>
          );
        })}
      </List>
    </Stack>
  );
}
