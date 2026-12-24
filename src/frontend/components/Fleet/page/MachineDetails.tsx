'use client';

import { useId, useState } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { DetailsHead, Fold, MoreMenu, Question, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineView } from '@/shared/types/fleet';
import CopySheet from '../sheets/CopySheet';
import UseHereSheet from '../sheets/UseHereSheet';
import FleetProblemAlert from '../FleetProblemAlert';
import { CONTROL_KEYS, NOT_ENCRYPTED_KEYS, controlWhy, isOlderVersion } from '../fleetText';
import KeepInStep from '../KeepInStep';
import MachineAddresses from '../MachineAddresses';
import { PowerSheet, SizeSheet } from '../sheets/SizeAndPower';
import StartTeamSheet from '../sheets/StartTeamSheet';
import AboutMachine from './AboutMachine';
import { machineState, machineWhat } from './machineWords';
import { WhatItMayDo } from './MayDo';
import NameField from './NameField';
import NeedsYou from './NeedsYou';
import type { PageParts } from './pageParts';
import { StateWords } from './RowState';
import { useMachineActions } from './useMachineActions';
import { useMachineResources } from './useMachineResources';
import WhatHappened from './WhatHappened';
import WhatItHas from './WhatItHas';
import WorkingThere from './WorkingThere';

type Opened = 'copy' | 'use' | 'size' | 'power' | 'team' | 'delete' | 'name';

export default function MachineDetails({ machine, page, onShowOnMap }: { machine: FleetMachineView; page: PageParts; onShowOnMap: () => void }) {
  const words = useI18n();
  const { t } = words;
  const id = useId();
  const [opened, setOpened] = useState<Opened | null>(null);
  const actions = useMachineActions(machine, page);
  const there = useMachineResources(machine);
  const { act, problem, doing } = actions;
  const { name, controls, managed, routes = [], homeNetworkNotEncrypted } = machine;
  const close = () => setOpened(null);
  const thisVersion = page.thisMachine.flujoVersion;
  const shown = doing ? { state: 'working' as const, text: doing } : machineState(machine, words);
  const trouble = problem ?? machine.problem;
  const isStateInTrouble = shown.state === 'failed' && trouble !== undefined && trouble === machine.problem;
  const isUpdatable = managed && controls.update.available && isOlderVersion(machine.flujoVersion, thisVersion);
  const mayStartTeams = machine.scopesHeld.includes('operate');

  const items = ([
    [controls.sleep.available, 'sleep', CONTROL_KEYS.sleep, () => void act({ action: 'sleep' })],
    [controls.restart.available, 'restart', CONTROL_KEYS.restart, () => void act({ action: 'restart' })],
    [mayStartTeams, 'team', 'fleet.team.button', () => setOpened('team')],
    [controls.copy.available, 'copy', CONTROL_KEYS.copy, () => setOpened('copy')],
    [controls.resize.available, 'size', CONTROL_KEYS.resize, () => setOpened('size')],
    [controls['set-power'].available, 'power', CONTROL_KEYS['set-power'], () => setOpened('power')],
    [true, 'map', 'machines.showOnMap', onShowOnMap],
    [controls.rename.available, 'name', CONTROL_KEYS.rename, () => setOpened('name')],
    [controls.unlink.available, 'unlink', CONTROL_KEYS.unlink, actions.unlink],
    [controls.delete.available, 'delete', CONTROL_KEYS.delete, () => setOpened('delete')],
  ] as const).flatMap(([isPossible, key, label, onSelect]): MoreMenuItem[] => (isPossible ? [{ key, label: t(label), onSelect }] : []));

  return (
    <Stack component="section" aria-labelledby={id} data-machine={machine.machineId} spacing={2.5}>
      {opened === 'name' ? (
        <NameField
          name={name}
          isSaving={page.actions.isPending(`${machine.machineId}:rename`)}
          onCancel={close}
          onSave={(next) => { void actions.rename(next).then((isSaved) => { if (isSaved) close(); }); }}
        />
      ) : (
        <DetailsHead id={id} name={name} about={machineWhat(machine, words, thisVersion)}>
          <Button variant="outlined" color="inherit" disabled={!controls.open.available || actions.isOpening()} onClick={() => { void actions.open(); }}>{t(CONTROL_KEYS.open)}</Button>
          {controls.wake.available && machine.state !== 'online' && (
            <Button variant="outlined" color="inherit" disabled={Boolean(doing)} onClick={() => { void act({ action: 'wake' }); }}>{t(CONTROL_KEYS.wake)}</Button>
          )}
          {isUpdatable && (
            <Button variant="outlined" color="inherit" disabled={Boolean(doing)} onClick={() => { void act({ action: 'update' }); }}>{t('fleet.update.button', { version: thisVersion ?? '' })}</Button>
          )}
          <MoreMenu label={t('machines.more', { name })} items={items} />
        </DetailsHead>
      )}
      <Stack spacing={0.5}>
        <Box aria-live="polite">
          {!isStateInTrouble && <StateWords shown={shown} />}
          {'detail' in shown && shown.detail && <Typography variant="body2" color="textSecondary">{shown.detail}</Typography>}
          {trouble && <FleetProblemAlert dense problem={trouble} />}
        </Box>
        {!controls.open.available && <Typography variant="body2" color="textSecondary">{controlWhy(controls.open, t)}</Typography>}
        {isUpdatable && <Typography variant="body2" color="textSecondary">{t('machines.updateHelp', { version: machine.flujoVersion ?? '' })}</Typography>}
      </Stack>

      <NeedsYou matters={page.mattersOf(machine.machineId)} />
      <WorkingThere machine={machine} page={page} actions={actions} there={there} />
      <WhatItMayDo key={machine.scopesGranted.join()} machine={machine} page={page} />
      <KeepInStep machine={machine} />
      <WhatItHas machine={machine} actions={actions} there={there} onUseHere={() => setOpened('use')} />
      <WhatHappened page={page} of={machine.machineId} />
      <Box>
        {(routes.length > 0 || homeNetworkNotEncrypted) && (
          <Fold title={t('fleet.address.title')}>
            <MachineAddresses routes={routes} notEncrypted={homeNetworkNotEncrypted && t(NOT_ENCRYPTED_KEYS[homeNetworkNotEncrypted], { name })} />
          </Fold>
        )}
        <Fold title={t('machines.about.title')}><AboutMachine machine={machine} /></Fold>
      </Box>

      <CopySheet isOpen={opened === 'copy'} machine={machine} page={page} onClose={close} />
      <UseHereSheet isOpen={opened === 'use'} machine={machine} page={page} onClose={close} />
      <StartTeamSheet isOpen={opened === 'team'} machine={machine} page={page} onClose={close} />
      {managed && <SizeSheet isOpen={opened === 'size'} machine={machine} managed={managed} actions={actions} onClose={close} />}
      {managed && <PowerSheet isOpen={opened === 'power'} machine={machine} managed={managed} actions={actions} onClose={close} />}
      <Question
        open={opened === 'delete'}
        title={t('machines.delete.title', { name })}
        description={t('machines.delete.text')}
        actionLabel={t(CONTROL_KEYS.delete)}
        safeLabel={t('fleet.common.cancel')}
        onAction={() => { close(); void act({ action: 'delete' }).then((isDeleted) => { if (isDeleted) page.close(); }); }}
        onClose={close}
      />
    </Stack>
  );
}
