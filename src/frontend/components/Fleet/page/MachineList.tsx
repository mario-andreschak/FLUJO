'use client';

import { useMemo, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import GroupedList from '@/frontend/components/shared/list/GroupedList';
import { useChoosing } from '@/frontend/components/shared/list/useChoosing';
import { useListOrder } from '@/frontend/components/shared/list/useListOrder';
import { useListView, type useListLook } from '@/frontend/components/shared/list/useListView';
import type { MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOf } from '@/frontend/utils/request';
import { FLEET_MACHINES_ACTIONS, type FleetMachinesAction, type FleetMachineView } from '@/shared/types/fleet';
import { isBuilding } from '../creations';
import CopySheet from '../sheets/CopySheet';
import EntryRow from './EntryRow';
import { chatsAfterUpdate, MACHINE_CAN } from './machineCan';
import { machineLens, openedOf, type Entry } from './machineOrder';
import MachineSetup from './MachineSetup';
import type { PageParts } from './pageParts';
import { SEVERAL_LABELS, type SeveralMachines } from './useSeveralMachines';

const machinesIn = (entries: readonly Entry[]) => entries.flatMap(entry => entry.kind === 'machine' ? [entry.machine] : []);

/** All machines, teams and agents of other programs, and what can be done with one or several of them. */
export default function MachineList({ entries, look, page, several, openKey, isBusy, thisNote, more }: {
  entries: readonly Entry[];
  look: ReturnType<typeof useListLook>;
  page: PageParts;
  several: SeveralMachines;
  /** The entry whose details stand beside the list. */
  openKey?: string;
  isBusy: (machine: FleetMachineView) => boolean;
  /** What this computer says besides its chats, such as changes to look at. */
  thisNote?: string;
  more: MoreMenuItem[];
}) {
  const words = useI18n();
  const { t, tp, formatNumber } = words;
  const { thisMachine, stateOf, waitingOn } = page;
  const thisId = thisMachine.machineId;
  const order = useListOrder('machines');
  const [setupId, setSetupId] = useState<string>();
  const [copyTo, setCopyTo] = useState<readonly FleetMachineView[]>([]);
  const lens = useMemo(() => machineLens(words, { thisId, folderOf: order.folderOf, stateOf, waitingOn }), [words, thisId, order.folderOf, stateOf, waitingOn]);
  const view = useListView({ look, items: entries, lens, rankOf: order.rankOf });
  const entryOf = (id: string) => entries.find(entry => lens.idOf(entry) === id);
  const choosing = useChoosing({
    shown: view.shown.map(lens.idOf),
    openId: openKey,
    onOpen: id => {
      const entry = entryOf(id);
      if (entry) page.open(openedOf(entry, thisId));
    },
    canChoose: id => {
      const entry = entryOf(id);
      return entry?.kind === 'machine' && !entry.machine.isThis && !isBuilding(entry.machine);
    },
  });
  const setUp = machinesIn(entries).find(({ machineId }) => machineId === setupId);
  const folders = [...new Set(entries.map(lens.folderOf).filter(Boolean))];

  const thatCan = (action: FleetMachinesAction, machines: readonly FleetMachineView[]) =>
    machines.filter(machine => MACHINE_CAN[action](machine, thisMachine.flujoVersion) && (action === 'disconnect' || !isBusy(machine)));
  const menuOf = (chosen: readonly Entry[]): MoreMenuItem[] => {
    const machines = machinesIn(chosen).filter(({ isThis }) => !isThis);
    const withCount = (kind: string, { length }: readonly FleetMachineView[]) => chosen.length === 1 ? kind : t('machines.has.count', { kind, count: formatNumber(length) });
    const [only, ...others] = machinesIn(chosen).filter(machine => !isBuilding(machine));
    const canTakeCopies = machines.filter(({ controls }) => controls.copy.available);
    return [
      ...(only && !others.length && chosen.length === 1 ? [{ key: 'settings', label: t('ui.list.allSettings'), onSelect: () => setSetupId(only.machineId), onlyLooks: true }] : []),
      ...(canTakeCopies.length ? [{ key: 'copy-to', label: withCount(t('machines.several.copy'), canTakeCopies), onSelect: () => setCopyTo(canTakeCopies) }] : []),
      ...FLEET_MACHINES_ACTIONS.flatMap(action => {
        const able = thatCan(action, machines);
        const kind = action === 'update' ? t('fleet.update.button', { version: thisMachine.flujoVersion ?? '' }) : t(SEVERAL_LABELS[action]);
        return able.length ? [{ key: action, label: withCount(kind, able), onSelect: () => { if (action === 'disconnect') choosing.end(); void several.act(action, able); } }] : [];
      }),
    ];
  };
  const aboutChosen = (chosen: readonly Entry[]) => {
    const updatable = thatCan('update', machinesIn(chosen));
    const chatsThat = (what: ReturnType<typeof chatsAfterUpdate>) => updatable.filter(machine => chatsAfterUpdate(machine) === what).reduce((sum, { resources }) => sum + (resources?.runningChats ?? 0), 0);
    const chatsAtWork = [
      { said: 'machines.several.updateStops', count: chatsThat('stop') },
      { said: 'machines.several.updateGoesOn', count: chatsThat('goOn') },
      { said: 'machines.several.atWork', count: chatsThat('unknown') },
    ] as const;
    return chatsAtWork.map(({ said, count }) => count > 0 && (
      <Typography key={said} variant="body2" color="textSecondary" sx={{ order: -1, flexBasis: '100%' }}>{tp(said, count)}</Typography>
    ));
  };

  return (
    <Box sx={{ containerType: 'inline-size' }}>
      <Failed reason={order.notSaved === undefined ? undefined : reasonOf(order.notSaved)} onClose={order.forgetNotSaved}>{t('machines.notMoved')}</Failed>
      <GroupedList
        view={view}
        choosing={choosing}
        openId={openKey}
        folders={folders}
        onMove={move => order.move(view.ownIds(), move, true)}
        menuOf={menuOf}
        aboutChosen={aboutChosen}
        more={more}
      >
        {(entry, row) => (
          <EntryRow entry={entry} thisMachine={thisMachine} thisNote={thisNote} nameOf={page.nameOf} stateOf={stateOf} waitingOn={waitingOn} href={page.hrefOf(openedOf(entry, thisId))} {...row} />
        )}
      </GroupedList>
      {setUp && <MachineSetup machine={setUp} page={page} onClose={() => setSetupId(undefined)} />}
      {copyTo.length > 0 && <CopySheet isOpen machines={copyTo} page={page} onClose={() => setCopyTo([])} />}
    </Box>
  );
}
