'use client';

import { useId, useState } from 'react';
import { Box, Button, Link, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { DetailsHead, Fold, MoreMenu, Question, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetControlReason, FleetControlState, FleetMachineView } from '@/shared/types/fleet';
import CopySheet from '../sheets/CopySheet';
import UseHereSheet from '../sheets/UseHereSheet';
import FleetProblemAlert from '../FleetProblemAlert';
import { CONTROL_KEYS, NOT_ENCRYPTED_KEYS, controlWhy } from '../fleetText';
import KeepInStep from '../KeepInStep';
import MachineAddresses from '../MachineAddresses';
import { PowerSheet, SizeSheet } from '../sheets/SizeAndPower';
import StartTeamSheet from '../sheets/StartTeamSheet';
import AboutMachine from './AboutMachine';
import { chatsAfterUpdate, MACHINE_CAN } from './machineCan';
import MachineSetup from './MachineSetup';
import { hasNewer, machineWhat } from './machineWords';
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

type Opened = 'copy' | 'use' | 'size' | 'power' | 'team' | 'delete' | 'name' | 'setup';

const UPDATE_WORDS = { goOn: 'machines.updateGoesOn', stop: 'machines.updateHelp', unknown: 'machines.updateTakes' } as const;

const HOW_TO_UPDATE = 'https://github.com/mario-andreschak/FLUJO/blob/main/docs/start-here/new-versions.md#how-renewing-works';

/** With these there is nothing to do, so there is nothing to say either. */
const NOTHING_TO_SAY: ReadonlySet<FleetControlReason | undefined> = new Set<FleetControlReason>(['not-managed', 'awake', 'not-running', 'this-flujo']);

export default function MachineDetails({ machine, page, onShowOnMap }: { machine: FleetMachineView; page: PageParts; onShowOnMap?: () => void }) {
  const words = useI18n();
  const { t } = words;
  const id = useId();
  const [opened, setOpened] = useState<Opened | null>(null);
  const actions = useMachineActions(machine, page);
  const there = useMachineResources(machine);
  const { act, doing } = actions;
  const { name, controls, managed, routes = [], homeNetworkNotEncrypted } = machine;
  const close = () => setOpened(null);
  const thisVersion = page.thisMachine.flujoVersion;
  const shown = page.stateOf(machine);
  const failed = actions.trouble?.action;
  const trouble = actions.trouble?.problem ?? machine.problem;
  const isAway = trouble !== undefined && trouble === machine.problem && machine.state === 'offline';
  const isStateInTrouble = isAway || (shown.state === 'failed' && trouble !== undefined && (failed !== undefined || trouble === machine.problem));
  const isWhyItCannotOpenSaid = trouble !== undefined && controls.open.reason === 'unreachable';
  const [isTrying, setIsTrying] = useState(false);
  const tryAgain = () => {
    setIsTrying(true);
    void page.refresh({ fresh: true }).finally(() => setIsTrying(false));
  };
  const isUpdatable = MACHINE_CAN.update(machine, thisVersion);

  const choice = (key: string, control: FleetControlState, label: string, onSelect: () => void): MoreMenuItem[] => {
    if (control.available) return [{ key, label, onSelect }];
    const why = NOTHING_TO_SAY.has(control.reason) ? undefined : controlWhy(control, t);
    return why ? [{ key, label, why }] : [];
  };
  const unlessBusy = (control: FleetControlState): FleetControlState => (doing ? { available: false, why: doing } : control);
  const mayRunTeams: FleetControlState = machine.scopesHeld.includes('operate') ? { available: true } : { available: false, why: t('fleet.control.why.noOperate') };
  const items = [
    ...choice('sleep', unlessBusy(controls.sleep), t(CONTROL_KEYS.sleep), () => { void act({ action: 'sleep' }); }),
    ...choice('restart', unlessBusy(controls.restart), t(CONTROL_KEYS.restart), () => { void act({ action: 'restart' }); }),
    ...choice('team', mayRunTeams, t('fleet.team.button'), () => setOpened('team')),
    ...choice('copyTo', controls.copy, t(CONTROL_KEYS.copy), () => setOpened('copy')),
    ...choice('size', controls.resize, t(CONTROL_KEYS.resize), () => setOpened('size')),
    ...choice('power', controls['set-power'], t(CONTROL_KEYS['set-power']), () => setOpened('power')),
    ...(onShowOnMap ? [{ key: 'map', label: t('machines.showOnMap'), onSelect: onShowOnMap, onlyLooks: true }] : []),
    ...choice('name', controls.rename, t(CONTROL_KEYS.rename), () => setOpened('name')),
    ...choice('unlink', controls.unlink, t(CONTROL_KEYS.unlink), actions.unlink),
    ...choice('delete', controls.delete, t(CONTROL_KEYS.delete), () => setOpened('delete')),
  ];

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
        <DetailsHead id={id} name={name} about={machineWhat(machine, words, thisVersion)} onSetup={() => setOpened('setup')} menu={<MoreMenu label={t('machines.more', { name })} items={items} />}>
          <Button variant="outlined" color="inherit" disabled={!controls.open.available || actions.isOpening()} onClick={() => { void actions.open(); }}>{t(CONTROL_KEYS.open)}</Button>
          {MACHINE_CAN.wake(machine, thisVersion) && (
            <Button variant="outlined" color="inherit" disabled={Boolean(doing)} onClick={() => { void act({ action: 'wake' }); }}>{t(CONTROL_KEYS.wake)}</Button>
          )}
          {isUpdatable && (
            <Button variant="outlined" color="inherit" disabled={Boolean(doing)} onClick={() => { void act({ action: 'update' }); }}>{t('fleet.update.button', { version: thisVersion ?? '' })}</Button>
          )}
        </DetailsHead>
      )}
      <Stack spacing={0.5}>
        <Box aria-live="polite">
          {!isStateInTrouble && <StateWords shown={shown} />}
          {shown.detail && !failed && <Typography variant="body2" color="textSecondary">{shown.detail}</Typography>}
          {trouble && (
            <FleetProblemAlert
              dense
              problem={trouble}
              machine={name}
              title={isAway ? shown.text : undefined}
              heading={failed && t('machines.didNotWork', { what: t(CONTROL_KEYS[failed]) })}
              onRetry={trouble === machine.problem ? tryAgain : undefined}
              retrying={isTrying}
              onClose={actions.trouble && (() => { void actions.forgetTrouble(); })}
            />
          )}
        </Box>
        {!controls.open.available && !isWhyItCannotOpenSaid && <Typography variant="body2" color="textSecondary">{controlWhy(controls.open, t)}</Typography>}
        {isUpdatable && <Typography variant="body2" color="textSecondary">{t(UPDATE_WORDS[chatsAfterUpdate(machine)], { version: machine.flujoVersion ?? '' })}</Typography>}
        {!managed && hasNewer(machine, thisVersion) && (
          <Typography variant="body2" color="textSecondary">
            {t('machines.updateThere', { name })} <Link href={HOW_TO_UPDATE} target="_blank" rel="noopener noreferrer">{t('machines.updateHow')}</Link>
          </Typography>
        )}
        {machine.notIntroduced && <Typography variant="body2" color="textSecondary">{t('machines.notIntroduced')}</Typography>}
      </Stack>

      {page.isWaitingKnown ? (
        <>
          <NeedsYou chats={page.waitingOn(machine.machineId)} />
          <WorkingThere machine={machine} page={page} actions={actions} there={there} />
          <WhatItMayDo machine={machine} page={page} />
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
        </>
      ) : <Spinner className="after-a-second" />}

      {opened === 'setup' && <MachineSetup machine={machine} page={page} onClose={close} />}
      <CopySheet isOpen={opened === 'copy'} machines={[machine]} page={page} onClose={close} />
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
        onAction={() => { close(); void act({ action: 'delete' }); }}
        onClose={close}
      />
    </Stack>
  );
}
