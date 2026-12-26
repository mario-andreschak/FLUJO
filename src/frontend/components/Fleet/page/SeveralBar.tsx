'use client';

import { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { ChosenBar, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_MACHINES_ACTIONS, type FleetMachineView, type FleetMachinesAction } from '@/shared/types/fleet';
import { problemWords } from '../problemWords';
import CopySheet from '../sheets/CopySheet';
import { chatsAfterUpdate, MACHINE_CAN } from './machineCan';
import type { PageParts } from './pageParts';
import { SEVERAL_LABELS, type FailedOnSome, type SeveralMachines } from './useSeveralMachines';

/** What can be done with the chosen machines, and with how many of them. */
export default function SeveralBar({ several, listed, page, isBusy, thisVersion }: {
  several: SeveralMachines;
  listed: readonly FleetMachineView[];
  page: Pick<PageParts, 'actions' | 'openWindow'>;
  isBusy: (machine: FleetMachineView) => boolean;
  thisVersion?: string;
}) {
  const { t, tp, formatNumber } = useI18n();
  const [copyTo, setCopyTo] = useState<readonly FleetMachineView[]>([]);
  const chosen = listed.filter(({ machineId }) => several.chosen?.has(machineId));
  const thatCan = (action: FleetMachinesAction) => chosen.filter((machine) => MACHINE_CAN[action](machine, thisVersion) && (action === 'disconnect' || !isBusy(machine)));
  const chatsOn = (machines: FleetMachineView[]) => machines.reduce((sum, { resources }) => sum + (resources?.runningChats ?? 0), 0);
  const updatable = thatCan('update');
  const chatsThat = (what: ReturnType<typeof chatsAfterUpdate>) => chatsOn(updatable.filter((machine) => chatsAfterUpdate(machine) === what));
  const chatsAtWork = [
    { words: 'machines.several.updateStops', count: chatsThat('stop') },
    { words: 'machines.several.updateGoesOn', count: chatsThat('goOn') },
    { words: 'machines.several.atWork', count: chatsThat('unknown') },
  ] as const;
  const withCount = (kind: string, { length }: readonly FleetMachineView[]) => t('machines.has.count', { kind, count: formatNumber(length) });
  const canTakeCopies = chosen.filter(({ controls }) => controls.copy.available);
  return (
    <ChosenBar count={chosen.length} onAll={() => several.choose([...several.chosen ?? [], ...listed.map(({ machineId }) => machineId)])} onDone={several.end}>
      {chatsAtWork.map(({ words, count }) => count > 0 && (
        <Typography key={words} variant="body2" color="textSecondary" sx={{ order: -1, flexBasis: '100%' }}>{tp(words, count)}</Typography>
      ))}
      {canTakeCopies.length > 0 && <QuietButton onClick={() => setCopyTo(canTakeCopies)}>{withCount(t('machines.several.copy'), canTakeCopies)}</QuietButton>}
      {FLEET_MACHINES_ACTIONS.map((action) => {
        const machines = thatCan(action);
        const kind = action === 'update' ? t('fleet.update.button', { version: thisVersion ?? '' }) : t(SEVERAL_LABELS[action]);
        return machines.length > 0 && (
          <QuietButton key={action} onClick={() => { void several.act(action, machines); }}>{withCount(kind, machines)}</QuietButton>
        );
      })}
      {copyTo.length > 0 && <CopySheet isOpen machines={copyTo} page={page} onClose={() => setCopyTo([])} />}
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
