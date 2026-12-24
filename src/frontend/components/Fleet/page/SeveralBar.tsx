'use client';

import { Alert, Typography } from '@mui/material';
import { ChosenBar, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_MACHINES_ACTIONS, type FleetMachineView } from '@/shared/types/fleet';
import { problemWords } from '../problemWords';
import { MACHINE_CAN } from './machineCan';
import { SEVERAL_LABELS, type FailedOnSome, type SeveralMachines } from './useSeveralMachines';

/** What can be done with the chosen machines, and with how many of them. */
export default function SeveralBar({ several, listed, thisVersion }: { several: SeveralMachines; listed: readonly FleetMachineView[]; thisVersion?: string }) {
  const { t, formatNumber } = useI18n();
  const chosen = listed.filter(({ machineId }) => several.chosen?.has(machineId));
  return (
    <ChosenBar count={chosen.length} onAll={() => several.choose(listed.map(({ machineId }) => machineId))} onDone={several.end}>
      {FLEET_MACHINES_ACTIONS.map((action) => {
        const machines = chosen.filter((machine) => MACHINE_CAN[action](machine, thisVersion) && (action === 'disconnect' || !several.isBusy(machine.machineId)));
        const kind = action === 'update' ? t('fleet.update.button', { version: thisVersion ?? '' }) : t(SEVERAL_LABELS[action]);
        return machines.length > 0 && (
          <QuietButton key={action} onClick={() => { void several.act(action, machines); }}>{t('machines.has.count', { kind, count: formatNumber(machines.length) })}</QuietButton>
        );
      })}
    </ChosenBar>
  );
}

/** On which machines it did not work, those with the same reason in one line. */
export function SeveralFailed({ failed: { action, machines }, onClose }: { failed: FailedOnSome; onClose: () => void }) {
  const { t, tp, locale, formatList } = useI18n();
  const byReason = [...Map.groupBy(machines, ({ problem }) => problemWords(problem, t, locale).title)];
  return (
    <Alert severity="warning" onClose={onClose} sx={{ overflowWrap: 'anywhere' }}>
      <Typography variant="body2" sx={{ fontWeight: 570 }}>{tp('machines.several.failed', machines.length, { what: t(SEVERAL_LABELS[action]) })}</Typography>
      {byReason.map(([reason, those]) => (
        <Typography key={reason} variant="body2">{t('machines.several.reason', { machines: formatList(those.map(({ name }) => name)), reason })}</Typography>
      ))}
    </Alert>
  );
}
