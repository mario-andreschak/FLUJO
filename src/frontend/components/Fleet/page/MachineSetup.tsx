'use client';

import { Stack, Typography } from '@mui/material';
import BoltRounded from '@mui/icons-material/BoltRounded';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import HubRounded from '@mui/icons-material/HubRounded';
import LabelRounded from '@mui/icons-material/LabelRounded';
import SecurityRounded from '@mui/icons-material/SecurityRounded';
import SpeedRounded from '@mui/icons-material/SpeedRounded';
import SyncRounded from '@mui/icons-material/SyncRounded';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { FixedFields } from '@/frontend/components/shared/setup/OtherFields';
import SetupWindow, { type SetupPart } from '@/frontend/components/shared/setup/SetupWindow';
import { Group } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetControlState, FleetMachineView } from '@/shared/types/fleet';
import { isBuilding } from '../creations';
import FleetProblemAlert from '../FleetProblemAlert';
import { controlWhy, NOT_ENCRYPTED_KEYS } from '../fleetText';
import IntroductionSetting from '../IntroductionSetting';
import KeepInStep from '../KeepInStep';
import MachineAddresses from '../MachineAddresses';
import ReachSettings from '../ReachSettings';
import { PowerForm, SizeForm } from '../sheets/SizeAndPower';
import AboutMachine from './AboutMachine';
import { MACHINE_FIELDS } from './machineFields';
import { ScopeSwitches } from './MayDo';
import NameField from './NameField';
import type { PageParts } from './pageParts';
import { useMachineActions, type MachineActions } from './useMachineActions';

interface PartProps { machine: FleetMachineView; page: PageParts; actions: MachineActions }

/** Why a setting cannot be changed now, in the place where it would be. */
function NotNow({ control }: { control: FleetControlState }) {
  const { t } = useI18n();
  return <Typography color="textSecondary">{controlWhy(control, t)}</Typography>;
}

function Name({ machine, page, actions }: PartProps) {
  const { controls: { rename }, isThis } = machine;
  useHasControl('name');
  if (!isThis && !rename.available) return <><Typography>{machine.name}</Typography><NotNow control={rename} /></>;
  return <NameField key={machine.name} name={machine.name} isSaving={page.actions.isPending(`${machine.machineId}:rename`)} onSave={name => { void actions.rename(name); }} />;
}

function MayDo({ machine, page }: PartProps) {
  useHasControl('scopesGranted');
  return <ScopeSwitches machine={machine} page={page} />;
}

function SizeAndPower({ machine, managed, actions }: PartProps & { managed: NonNullable<FleetMachineView['managed']> }) {
  const { t } = useI18n();
  const { resize, 'set-power': power } = machine.controls;
  useHasControl('managed.size', 'managed.power', 'managed.idleMinutes');
  const now = JSON.stringify([managed.size, managed.power, managed.idleMinutes]);
  return (
    <Stack key={now} spacing={4}>
      <Group title={t('fleet.panel.size')}>{resize.available ? <SizeForm managed={managed} actions={actions} /> : <NotNow control={resize} />}</Group>
      <Group title={t('fleet.panel.power')}>{power.available ? <PowerForm managed={managed} actions={actions} /> : <NotNow control={power} />}</Group>
    </Stack>
  );
}

/** Everything about one machine. Each change goes there by itself. */
export default function MachineSetup({ machine, page, onClose }: { machine: FleetMachineView; page: PageParts; onClose: () => void }) {
  const { t } = useI18n();
  const actions = useMachineActions(machine, page);
  const own = { machine, page, actions };
  const { name, isThis, managed, routes = [], homeNetworkNotEncrypted } = machine;
  const linked = page.machines.filter(other => !isBuilding(other));
  const problem = actions.trouble?.problem;
  const parts: SetupPart[] = [
    { key: 'name', label: t('setup.machine.name'), icon: <LabelRounded />, content: <Name {...own} /> },
    ...(isThis ? [
      ...(linked.length ? [{
        key: 'may',
        label: t('setup.machine.othersMay'),
        icon: <SecurityRounded />,
        content: <Stack spacing={4}>{linked.map(other => <Group key={other.machineId} title={other.name}><ScopeSwitches machine={other} page={page} /></Group>)}</Stack>,
      }] : []),
      {
        key: 'reach',
        label: t('fleet.reach.title'),
        icon: <HubRounded />,
        content: <Stack spacing={2}><ReachSettings />{linked.length > 0 && <IntroductionSetting />}</Stack>,
      },
    ] : [
      { key: 'may', label: t('machines.mayDo.title'), icon: <SecurityRounded />, content: <MayDo {...own} /> },
      { key: 'step', label: t('fleet.inStep.title'), icon: <SyncRounded />, content: <KeepInStep machine={machine} /> },
      ...(managed ? [{ key: 'size', label: t('setup.machine.size'), icon: <BoltRounded />, content: <SizeAndPower {...own} managed={managed} /> }] : []),
      ...(routes.length || homeNetworkNotEncrypted ? [{
        key: 'addresses',
        label: t('fleet.address.title'),
        icon: <HubRounded />,
        content: <MachineAddresses routes={routes} notEncrypted={homeNetworkNotEncrypted && t(NOT_ENCRYPTED_KEYS[homeNetworkNotEncrypted], { name })} />,
      }] : []),
    ]),
    { key: 'about', label: t('machines.about.title'), icon: <SpeedRounded />, content: <AboutMachine machine={machine} /> },
    { key: 'other', label: t('setup.other'), icon: <DataObjectRounded />, content: <FixedFields saved={machine} places={MACHINE_FIELDS} /> },
  ];
  return (
    <SetupWindow
      title={isThis ? t('machines.thisComputer') : name}
      parts={parts}
      note={problem && <FleetProblemAlert dense problem={problem} onClose={() => { void actions.forgetTrouble(); }} />}
      onClose={onClose}
    />
  );
}
