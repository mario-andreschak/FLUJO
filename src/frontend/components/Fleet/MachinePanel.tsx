'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, Divider, IconButton, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import AddLinkRounded from '@mui/icons-material/AddLinkRounded';
import BedtimeRounded from '@mui/icons-material/BedtimeRounded';
import GroupsRounded from '@mui/icons-material/GroupsRounded';
import SystemUpdateAltRounded from '@mui/icons-material/SystemUpdateAltRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import LinkOffRounded from '@mui/icons-material/LinkOffRounded';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import PowerSettingsNewRounded from '@mui/icons-material/PowerSettingsNewRounded';
import SpeedRounded from '@mui/icons-material/SpeedRounded';
import WbSunnyRounded from '@mui/icons-material/WbSunnyRounded';
import ZoomInRounded from '@mui/icons-material/ZoomInRounded';
import type {
  FleetControlState, FleetMachineAction, FleetMachineActionResult, FleetMachineControl, FleetMachineSize, FleetMachineView, FleetPowerMode,
  FleetProblem, FleetScope, FleetTeamStartResult, FleetUnlinkResult,
} from '@/shared/types/fleet';
import { FLEET_SCOPES, fleetActionLimitMs } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { FLEET_API } from './api';
import ControlButton from './ControlButton';
import CopyDialog from './CopyDialog';
import FleetProblemAlert from './FleetProblemAlert';
import KeepInStep from './KeepInStep';
import KindLogo from './KindLogo';
import MachineResources from './MachineResources';
import { defaultOpenWindow, openMachine, reserveWindow, type OpenWindow } from './openMachine';
import UseHereDialog from './UseHereDialog';
import IntroductionSetting from './IntroductionSetting';
import ReachSettings from './ReachSettings';
import MachineAddresses from './MachineAddresses';
import ScopeEditor from './ScopeEditor';
import StartTeamDialog from './StartTeamDialog';
import { ConfirmMachineDialog, PowerDialog, ResizeDialog, UpdateMachineDialog } from './MachineDialogs';
import {
  CONTROL_KEYS, NOT_ENCRYPTED_KEYS, ROUTE_HELP_KEYS, ROUTE_KEYS, SCOPE_KEYS, answersSlowly, formatCost, formatSize, isOlderVersion, kindName, machineStateName, powerText, relativeTime,
} from './fleetText';
import { STATE_COLORS, stateTone } from './visuals';
import type { FleetActionRunner } from './useFleetAction';

export interface MachinePanelProps {
  machine: FleetMachineView;
  actions: FleetActionRunner;
  onClose: () => void;
  onChanged: () => void;
  onNotice: (text: string) => void;
  onRemoved: () => void;
  onFlyInto: () => void;
  /** Opens a URL from the machine's own window, after the button press that asked for it. */
  openWindow?: OpenWindow;
  /** Brings "How other FLUJOs reach this one" into view (this FLUJO only). */
  showReach?: boolean;
  /** The FLUJO version running here, offered to machines this FLUJO made that run an older one. */
  thisVersion?: string;
  /** A team started on this machine: the page shows it. */
  onTeamStarted?: (started: FleetTeamStartResult) => void;
}

const ANSWER_MARGIN_MS = 60_000;

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: '112px 1fr', gap: 1, py: 0.6, alignItems: 'baseline' }}>
      <Typography component="dt" variant="caption" color="text.secondary" sx={{ fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: '0.66rem' }}>{label}</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Typography>
    </Box>
  );
}

function scopeText(scopes: FleetScope[], t: ReturnType<typeof useI18n>['t']): string {
  if (FLEET_SCOPES.every((scope) => scopes.includes(scope))) return t('fleet.scope.all');
  if (scopes.length === 0) return t('fleet.scope.none');
  return FLEET_SCOPES.filter((scope) => scopes.includes(scope)).map((scope) => t(SCOPE_KEYS[scope])).join(', ');
}

/** The selected machine: what it is, how it is reached, what it costs, its problem, and every control it offers. */
export default function MachinePanel({
  machine, actions, onClose, onChanged, onNotice, onRemoved, onFlyInto, openWindow = defaultOpenWindow, showReach = false, thisVersion,
  onTeamStarted,
}: MachinePanelProps) {
  const { t, localeInfo, formatNumber } = useI18n();
  const theme = useTheme();
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'resize' | 'power' | 'copy' | 'use' | 'unlink' | 'delete' | 'team' | 'update' | null>(null);
  const money = (amount: number) => formatNumber(amount, { style: 'currency', currency: 'USD', maximumFractionDigits: amount < 1 ? 3 : 2 });
  const control = (name: FleetMachineControl) => machine.controls?.[name];
  const key = (name: string) => `${machine.machineId}:${name}`;
  const reachRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (showReach) reachRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [showReach]);

  const act = async (name: string, action: FleetMachineAction, done: string) => {
    setProblem(null);
    const result = await actions.run<FleetMachineActionResult>(key(name), FLEET_API.machineAction(machine.machineId), {
      method: 'POST', body: action, timeoutMs: fleetActionLimitMs(action.action) + ANSWER_MARGIN_MS,
    });
    if (!result.ok) {
      setProblem(result.problem);
      return false;
    }
    onNotice(done);
    onChanged();
    return true;
  };

  const open = async () => {
    setProblem(null);
    const failed = await openMachine(actions, key('open'), machine.machineId, reserveWindow(), openWindow);
    if (failed) setProblem(failed);
  };

  const rename = async () => {
    const name = renaming?.trim();
    if (!name || name === machine.name) {
      setRenaming(null);
      return;
    }
    setProblem(null);
    const target = machine.isThis ? FLEET_API.thisMachine : FLEET_API.link(machine.machineId);
    const result = await actions.run(key('rename'), target, { method: 'PATCH', body: { name } });
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    setRenaming(null);
    onNotice(t('fleet.panel.renamed', { name }));
    onChanged();
  };

  const unlink = async () => {
    setProblem(null);
    const result = await actions.run<FleetUnlinkResult>(key('unlink'), FLEET_API.link(machine.machineId), { method: 'DELETE', body: {} });
    setDialog(null);
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    onNotice(t(result.data?.peerTold === false ? 'fleet.panel.unlinkedQuiet' : 'fleet.panel.unlinked', { name: machine.name }));
    onRemoved();
  };

  const remove = async () => {
    const ok = await act('delete', { action: 'delete' }, t('fleet.panel.deleted', { name: machine.name }));
    setDialog(null);
    if (ok) onRemoved();
  };

  const resize = async (size: FleetMachineSize) => {
    if (await act('resize', { action: 'resize', size }, t('fleet.panel.resized', { name: machine.name }))) setDialog(null);
  };

  const setPower = async (power: FleetPowerMode, idleMinutes: number) => {
    if (await act('set-power', { action: 'set-power', power, idleMinutes }, t('fleet.panel.powerSaved', { name: machine.name }))) setDialog(null);
  };

  const update = async () => {
    await act('update', { action: 'update' }, t('fleet.update.done', { name: machine.name, version: thisVersion ?? '' }));
    setDialog(null);
  };

  const teamStarted = (started: FleetTeamStartResult) => {
    setDialog(null);
    onNotice(t('fleet.team.started', { name: machine.name }));
    onTeamStarted?.(started);
  };

  const managed = machine.managed;
  const costLines = formatCost(machine.cost, t, money);
  const asleep = machine.state === 'sleeping' || machine.state === 'offline';
  const showWake = asleep || machine.state === 'waking' || Boolean(control('wake')?.available);
  const counts = machine.resources;
  const teamControl: FleetControlState = machine.scopesHeld.includes('operate')
    ? { available: true }
    : { available: false, why: t('fleet.team.needOperate', { name: machine.name }) };
  const updatable = Boolean(managed && thisVersion && isOlderVersion(machine.flujoVersion, thisVersion));

  return (
    <Box component="section" aria-label={t('fleet.panel.machineLabel', { name: machine.name })} data-testid="fleet-machine-panel" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
      <Box
        sx={{
          px: 2.25,
          pt: 2,
          pb: 1.5,
          background: `linear-gradient(160deg, ${alpha(STATE_COLORS[machine.state], 0.16)}, transparent 70%)`,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
          <KindLogo kind={machine.kind} isThis={machine.isThis} size={48} dimmed={asleep} />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            {renaming === null ? (
              <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                <Typography variant="h6" component="h2" sx={{ fontWeight: 780, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{machine.name}</Typography>
                {control('rename')?.available && (
                  <Tooltip title={t('fleet.control.rename')}>
                    <IconButton size="small" aria-label={t('fleet.panel.renameNamed', { name: machine.name })} onClick={() => setRenaming(machine.name)}>
                      <ActionIcon.Edit fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
              </Stack>
            ) : (
              <Stack direction="row" spacing={1} component="form" onSubmit={(event) => { event.preventDefault(); void rename(); }} sx={{ alignItems: 'center' }}>
                <TextField
                  size="small"
                  autoFocus
                  label={t('fleet.panel.newName')}
                  value={renaming}
                  onChange={(event) => setRenaming(event.target.value)}
                  slotProps={{ htmlInput: { maxLength: 64 } }}
                  sx={{ flex: 1 }}
                />
                <Button type="submit" size="small" variant="contained" disabled={actions.isPending(key('rename'))}>{t('fleet.common.save')}</Button>
                <Button size="small" onClick={() => setRenaming(null)}>{t('fleet.common.cancel')}</Button>
              </Stack>
            )}
            <Stack direction="row" spacing={0.75} useFlexGap sx={{ mt: 0.75, flexWrap: 'wrap' }}>
              <Chip size="small" label={machine.isThis ? t('fleet.map.thisFlujo') : kindName(machine.kind, t)} variant="outlined" />
              <Chip size="small" color={answersSlowly(machine) ? 'warning' : stateTone(machine.state)} label={machineStateName(machine, t)} />
              {!machine.isThis && (
                <Tooltip title={t(ROUTE_HELP_KEYS[machine.route])}>
                  <Chip size="small" variant="outlined" label={t(ROUTE_KEYS[machine.route])} />
                </Tooltip>
              )}
            </Stack>
          </Box>
          <IconButton aria-label={t('fleet.panel.close')} onClick={onClose} size="small"><CloseRounded /></IconButton>
        </Stack>
      </Box>

      <Box sx={{ position: 'relative', flex: 1, minHeight: 0, overflow: 'auto', px: 2.25, py: 1.75 }}>
        <Stack spacing={2}>
          {(machine.slowDescriptionAt || machine.stillReading) && (
            <Typography role="status" variant="body2" color="text.secondary">
              {machine.slowDescriptionAt
                ? t('fleet.panel.answersSlowly', { when: relativeTime(machine.slowDescriptionAt, localeInfo.languageTag, t) })
                : t('fleet.panel.stillReading')}
            </Typography>
          )}
          {machine.problem && <FleetProblemAlert problem={machine.problem} />}
          {problem && <FleetProblemAlert problem={problem} />}

          <Stack spacing={1}>
            {!machine.isThis && (
              <ControlButton
                control={control('open')}
                busy={actions.isPending(key('open'))}
                label={t('fleet.control.openNamed', { name: machine.name })}
                variant="contained"
                size="large"
                startIcon={<OpenInNewRounded />}
                onClick={() => { void open(); }}
                sx={{ width: '100%', py: 1.1, borderRadius: 2.5 }}
              />
            )}
            {!machine.isThis && (
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))', gap: 1, '& > *': { minWidth: 0 }, '& .MuiButton-root': { width: '100%' } }}>
                {showWake ? (
                  <ControlButton control={control('wake')} busy={actions.isPending(key('wake'))} label={t(CONTROL_KEYS.wake)} variant="outlined" startIcon={<WbSunnyRounded />}
                    onClick={() => { void act('wake', { action: 'wake' }, t('fleet.panel.waking', { name: machine.name })); }} />
                ) : (
                  <ControlButton control={control('sleep')} busy={actions.isPending(key('sleep'))} label={t(CONTROL_KEYS.sleep)} variant="outlined" startIcon={<BedtimeRounded />}
                    onClick={() => { void act('sleep', { action: 'sleep' }, t('fleet.panel.sleeping', { name: machine.name })); }} />
                )}
                <ControlButton control={control('restart')} busy={actions.isPending(key('restart'))} label={t(CONTROL_KEYS.restart)} variant="outlined" startIcon={<ActionIcon.Restart />}
                  onClick={() => { void act('restart', { action: 'restart' }, t('fleet.panel.restarting', { name: machine.name })); }} />

                <ControlButton control={control('copy')} label={t(CONTROL_KEYS.copy)} variant="outlined" startIcon={<ActionIcon.Copy />} onClick={() => setDialog('copy')} />
                <ControlButton control={control('resize')} busy={actions.isPending(key('resize'))} label={t(CONTROL_KEYS.resize)} variant="outlined" startIcon={<SpeedRounded />} onClick={() => setDialog('resize')} />
                <ControlButton control={control('set-power')} busy={actions.isPending(key('set-power'))} label={t(CONTROL_KEYS['set-power'])} variant="outlined" startIcon={<PowerSettingsNewRounded />} onClick={() => setDialog('power')} />
                <ControlButton control={teamControl} busy={actions.isPending(key('team'))} label={t('fleet.team.button')} variant="outlined" startIcon={<GroupsRounded />} onClick={() => setDialog('team')} />
              </Box>
            )}
            {updatable && thisVersion && (
              <ControlButton
                control={control('update')}
                busy={actions.isPending(key('update'))}
                label={t('fleet.update.button', { version: thisVersion })}
                variant="outlined"
                color="secondary"
                startIcon={<SystemUpdateAltRounded />}
                onClick={() => setDialog('update')}
                sx={{ width: '100%' }}
              />
            )}
            <Button size="small" startIcon={<ZoomInRounded />} onClick={onFlyInto} sx={{ alignSelf: 'flex-start', textTransform: 'none', fontWeight: 650 }}>
              {t('fleet.panel.flyInto')}
            </Button>
          </Stack>

          <Box component="dl" sx={{ m: 0 }}>
            {machine.flujoVersion && <Fact label={t('fleet.panel.version')}>{[machine.flujoVersion, machine.newerVersion && t('fleet.panel.newerVersion', { version: machine.newerVersion })].filter(Boolean).join(' · ')}</Fact>}
            {machine.platform && <Fact label={t('fleet.panel.platform')}>{machine.platform}</Fact>}
            {!machine.isThis && <Fact label={t('fleet.panel.lastSeen')}>{relativeTime(machine.lastSeenAt, localeInfo.languageTag, t)}</Fact>}
            {managed && <Fact label={t('fleet.panel.size')}>{formatSize(managed.size, t)}</Fact>}
            {managed?.region && <Fact label={t('fleet.panel.region')}>{managed.region}</Fact>}
            {managed && <Fact label={t('fleet.panel.power')}>{powerText(machine, t)}</Fact>}
            {costLines.length > 0 && (
              <Fact label={t('fleet.panel.cost')}>
                {costLines.map((line) => <Box component="span" key={line} sx={{ display: 'block' }}>{line}</Box>)}
              </Fact>
            )}
            {!machine.isThis && <Fact label={t('fleet.panel.youMay')}>{scopeText(machine.scopesHeld, t)}</Fact>}
            {machine.introducedBy && (
              <Fact label={t('fleet.panel.introducedBy')}>
                <Box component="span" data-testid="fleet-introduced-by" sx={{ display: 'block', fontWeight: 650 }}>{machine.introducedBy.name}</Box>
                <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  {t('fleet.panel.introducedByText', { name: machine.introducedBy.name })}
                </Typography>
              </Fact>
            )}
            {machine.fingerprint && !machine.isThis && <Fact label={t('fleet.panel.words')}>{machine.fingerprint}</Fact>}
          </Box>

          {counts && (
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 1 }}>
              {([
                ['fleet.resources.models', counts.models],
                ['fleet.resources.agents', counts.agents],
                ['fleet.resources.tools', counts.tools],
                ['fleet.resources.chats', counts.chats],
                ['fleet.resources.personas', counts.personas],
                ['fleet.resources.swarms', counts.swarms],
              ] as const).map(([label, count]) => (
                <Box key={label} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, px: 1, py: 0.75, bgcolor: alpha(theme.palette.primary.main, 0.04) }}>
                  <Typography variant="h6" sx={{ fontWeight: 780, lineHeight: 1.1 }}>{count}</Typography>
                  <Typography variant="caption" color="text.secondary">{t(label)}</Typography>
                </Box>
              ))}
            </Box>
          )}

          {machine.isThis && <Box ref={reachRef}><ReachSettings /></Box>}

          {machine.isThis && <IntroductionSetting />}

          {!machine.isThis && <ScopeEditor key={machine.scopesGranted.join(',')} machine={machine} actions={actions} onSaved={(text) => { onNotice(text); onChanged(); }} />}

          {!machine.isThis && <KeepInStep key={machine.machineId} machine={machine} />}

          {!machine.isThis && (machine.homeNetworkNotEncrypted || (machine.routes && machine.routes.length > 0)) && (
            <MachineAddresses
              routes={machine.routes ?? []}
              notEncrypted={machine.homeNetworkNotEncrypted && t(NOT_ENCRYPTED_KEYS[machine.homeNetworkNotEncrypted], { name: machine.name })}
            />
          )}

          {!machine.isThis && (
            <Box>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 0.5 }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.resources.title')}</Typography>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<AddLinkRounded />}
                  onClick={() => setDialog('use')}
                  sx={{ textTransform: 'none', fontWeight: 650, borderRadius: 2 }}
                >
                  {t('fleet.use.open')}
                </Button>
              </Stack>
              <MachineResources key={machine.machineId} machine={machine} />
            </Box>
          )}

          {!machine.isThis && (
            <>
              <Divider />
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <ControlButton control={control('unlink')} label={t(CONTROL_KEYS.unlink)} color="warning" startIcon={<LinkOffRounded />} onClick={() => setDialog('unlink')} />
                <ControlButton control={control('delete')} label={t(CONTROL_KEYS.delete)} color="error" startIcon={<ActionIcon.Delete />} onClick={() => setDialog('delete')} />
              </Stack>
            </>
          )}
        </Stack>
      </Box>

      <CopyDialog machine={dialog === 'copy' ? machine : null} actions={actions} onClose={() => setDialog(null)} onCopied={onNotice} openWindow={openWindow} />
      {dialog === 'use' && <UseHereDialog machine={machine} actions={actions} onClose={() => setDialog(null)} onNotice={onNotice} />}
      <ResizeDialog machine={dialog === 'resize' ? machine : null} busy={actions.isPending(key('resize'))} onClose={() => setDialog(null)} onResize={(size) => { void resize(size); }} />
      {dialog === 'team' && <StartTeamDialog machine={machine} actions={actions} onClose={() => setDialog(null)} onStarted={teamStarted} />}
      {thisVersion && (
        <UpdateMachineDialog machine={dialog === 'update' ? machine : null} version={thisVersion} busy={actions.isPending(key('update'))} onCancel={() => setDialog(null)} onConfirm={() => { void update(); }} />
      )}
      <PowerDialog machine={dialog === 'power' ? machine : null} busy={actions.isPending(key('set-power'))} onClose={() => setDialog(null)} onSave={(power, minutes) => { void setPower(power, minutes); }} />
      <ConfirmMachineDialog
        machine={dialog === 'unlink' || dialog === 'delete' ? machine : null}
        mode={dialog === 'delete' ? 'delete' : 'unlink'}
        busy={actions.isPending(key('unlink')) || actions.isPending(key('delete'))}
        onCancel={() => setDialog(null)}
        onConfirm={() => { void (dialog === 'delete' ? remove() : unlink()); }}
      />
    </Box>
  );
}
