'use client';

import type { FleetMachineView } from '@/shared/types/fleet';
import { Facts } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Box } from '@mui/material';
import { ROUTE_HELP_KEYS, formatCost, formatSize, powerText } from '../fleetText';
import { scopeText } from './MayDo';
import { clock, systemName } from './machineWords';

/** What few people need to know about a machine. */
export default function AboutMachine({ machine }: { machine: FleetMachineView }) {
  const words = useI18n();
  const { t, formatNumber } = words;
  const { managed, introducedBy } = machine;
  const money = (amount: number) => formatNumber(amount, { style: 'currency', currency: 'USD', maximumFractionDigits: amount < 1 ? 3 : 2 });
  const costs = formatCost(machine.cost, t, money);
  return (
    <Facts
      facts={[
        machine.flujoVersion !== undefined && { label: t('fleet.panel.version'), value: machine.flujoVersion },
        machine.platform !== undefined && { label: t('fleet.panel.platform'), value: systemName(machine.platform) },
        machine.lastSeenAt !== undefined && { label: t('fleet.panel.lastSeen'), value: clock(machine.lastSeenAt, words) },
        { label: t('machines.about.route'), value: t(ROUTE_HELP_KEYS[machine.route]) },
        managed && { label: t('fleet.panel.size'), value: formatSize(managed.size, words) },
        managed?.region !== undefined && { label: t('fleet.panel.region'), value: managed.region },
        managed && { label: t('fleet.panel.power'), value: powerText(machine, t) },
        costs.length > 0 && { label: t('fleet.panel.cost'), value: costs.map((line) => <Box key={line}>{line}</Box>) },
        { label: t('fleet.panel.youMay'), value: scopeText(machine.scopesHeld, words) },
        introducedBy && { label: t('fleet.panel.introducedBy'), value: <>{introducedBy.name}<Box>{t('fleet.panel.introducedByText', { name: introducedBy.name })}</Box></> },
        machine.fingerprint !== '' && { label: t('fleet.panel.words'), value: machine.fingerprint },
      ]}
    />
  );
}
