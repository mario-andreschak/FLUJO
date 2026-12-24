'use client';

import React, { useCallback, useMemo, useState } from 'react';
import {
  Box, Button, CircularProgress, Divider, Drawer, IconButton, Paper, Snackbar, Stack, Tooltip, Typography, useMediaQuery,
} from '@mui/material';
import { alpha, keyframes, useTheme } from '@mui/material/styles';
import AddRounded from '@mui/icons-material/AddRounded';
import KeyRounded from '@mui/icons-material/KeyRounded';
import SatelliteAltRounded from '@mui/icons-material/SatelliteAltRounded';
import type { FleetMachineCreationView, FleetProblem, FleetTeamStartResult } from '@/shared/types/fleet';
import PageHeader from '@/frontend/components/shared/PageHeader';
import MachineChangesList from '@/frontend/components/MachineChanges/MachineChangesList';
import { useI18n } from '@/frontend/contexts/I18nContext';
import AccountsDialog from './AccountsDialog';
import ActivityFeed from './ActivityFeed';
import AddMachineDialog, { type AddMachineMode } from './AddMachineDialog';
import { FLEET_API } from './api';
import BuildingPanel from './BuildingPanel';
import FleetEmptyState from './FleetEmptyState';
import FleetMap from './FleetMap';
import FleetProblemAlert from './FleetProblemAlert';
import FleetSecretsNotice from './FleetSecretsNotice';
import FleetTree from './FleetTree';
import MachinePanel from './MachinePanel';
import OutsideAgents from './OutsideAgents';
import SwarmPanel from './SwarmPanel';
import { buildingMachine, buildingPollNeeded, isBuilding, liveCreations, withBuilding } from './creations';
import { relativeTime } from './fleetText';
import { NO_INSETS, machinesInOrder, selectionNodeId, selectionOf, swarmsOf, type FleetSelection, type Insets, type MapNode } from './layout';
import { useFleetAction } from './useFleetAction';
import { useFleetOverview } from './useFleetOverview';
import { useMachinesInfo } from './useMachinesInfo';

const PAGE_HEIGHT = {
  xs: 'calc(100dvh - var(--app-bar-height))',
  md: 'calc(100dvh - var(--app-bar-height) - var(--active-subnav-height))',
} as const;
const PANEL_WIDTH = 408;
/** How often the page asks how cloud machines being built are getting on, in case the live stream misses a step. */
const BUILDING_POLL_MS = 8_000;
const PANEL_GAP = 12;

const slideIn = keyframes`
  from { transform: translateX(24px); opacity: 0; }
  to { transform: none; opacity: 1; }
`;

/** The Fleet page: every FLUJO this one can reach, on a map and in a list, with what each is doing. */
export default function FleetPage() {
  const { t, localeInfo } = useI18n();
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'));
  const fleet = useFleetOverview();
  const actions = useFleetAction();
  const [selection, setSelection] = useState<FleetSelection | null>(null);
  const [focusMachineId, setFocusMachineId] = useState<string | null>(null);
  const [addMode, setAddMode] = useState<AddMachineMode | null>(null);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reachShown, setReachShown] = useState(false);
  const [removedBuilds, setRemovedBuilds] = useState<ReadonlySet<string>>(() => new Set());
  const [removeProblem, setRemoveProblem] = useState<{ creationId: string; problem: FleetProblem } | null>(null);
  const { overview: reported, refresh } = fleet;

  const knownIds = useMemo(() => new Set(reported?.machines.map((machine) => machine.machineId) ?? []), [reported]);
  const stepsSeen = useMemo(() => new Set(fleet.events.flatMap((event) => (event.kind === 'machine.step' && event.creationId ? [event.creationId] : []))), [fleet.events]);
  const machinesInfo = useMachinesInfo(Boolean(reported), (info) => (buildingPollNeeded(info, fleet.events, knownIds, stepsSeen) ? BUILDING_POLL_MS : null));
  const reportedCreations = machinesInfo.info?.creations;
  const creations = useMemo(
    () => liveCreations(reportedCreations ?? [], fleet.events, knownIds).filter((creation) => !removedBuilds.has(creation.creationId)),
    [reportedCreations, fleet.events, knownIds, removedBuilds],
  );
  const buildingWhy = t('fleet.map.buildingWhy');
  const overview = useMemo(
    () => (reported ? withBuilding(reported, creations.map((creation) => buildingMachine(creation, buildingWhy))) : null),
    [reported, creations, buildingWhy],
  );

  const machines = useMemo(() => (overview ? machinesInOrder(overview.thisMachine, overview.machines) : []), [overview]);
  const machineNames = useMemo(() => new Map(machines.map((machine) => [machine.machineId, machine.name])), [machines]);
  const machineName = useCallback((machineId: string) => machineNames.get(machineId) ?? null, [machineNames]);
  const empty = Boolean(overview) && overview?.machines.length === 0;

  const selectedMachine = selection ? machines.find((machine) => machine.machineId === selection.machineId) ?? null : null;
  const selectedSwarm = selection && selection.kind !== 'machine' && selectedMachine && overview
    ? swarmsOf(selectedMachine, overview.swarms).find((swarm) => swarm.swarmId === selection.swarmId) ?? null
    : null;
  const panelOpen = Boolean(selectedMachine && (selection?.kind !== 'agent' || selectedSwarm));
  const panelInset = !phone && panelOpen;
  const insets: Insets = useMemo(() => (panelInset ? { ...NO_INSETS, right: PANEL_WIDTH + PANEL_GAP } : NO_INSETS), [panelInset]);

  const changed = useCallback(() => { void refresh(); }, [refresh]);
  const select = useCallback((next: FleetSelection | null) => { setReachShown(false); setSelection(next); }, []);
  const onMapSelect = useCallback((node: MapNode | null) => { setReachShown(false); setSelection(node ? selectionOf(node) : null); }, []);
  const joined = (machineId: string) => {
    void refresh();
    setSelection({ kind: 'machine', machineId });
  };
  const teamStarted = useCallback((started: FleetTeamStartResult) => {
    setSelection({ kind: 'swarm', machineId: started.machineId, swarmId: started.teamId });
    void refresh({ fresh: true });
  }, [refresh]);

  const removeBuild = async (creation: FleetMachineCreationView) => {
    setRemoveProblem(null);
    const result = await actions.run(`remove-build:${creation.creationId}`, FLEET_API.machines, { method: 'DELETE', body: { creationId: creation.creationId } });
    if (!result.ok) {
      setRemoveProblem({ creationId: creation.creationId, problem: result.problem });
      return;
    }
    setRemovedBuilds((current) => new Set(current).add(creation.creationId));
    setSelection(null);
    setNotice(t('fleet.panel.failedBuildRemoved', { name: creation.name }));
    machinesInfo.reload();
  };

  const panel = (() => {
    if (!selection || !selectedMachine) return null;
    if (selection.kind === 'machine' && isBuilding(selectedMachine)) {
      const creation = creations.find((entry) => entry.creationId === selectedMachine.creation.creationId);
      return creation ? (
        <BuildingPanel
          key={selectedMachine.machineId}
          creation={creation}
          events={fleet.events}
          onClose={() => setSelection(null)}
          onRemove={() => { void removeBuild(creation); }}
          removing={actions.isPending(`remove-build:${creation.creationId}`)}
          removeProblem={removeProblem?.creationId === creation.creationId ? removeProblem.problem : null}
        />
      ) : null;
    }
    if (selection.kind === 'machine' || (selection.kind === 'swarm' && !selectedSwarm)) {
      return (
        <MachinePanel
          key={selectedMachine.machineId}
          machine={selectedMachine}
          actions={actions}
          onClose={() => setSelection(null)}
          onChanged={changed}
          onNotice={setNotice}
          onRemoved={() => { setSelection(null); changed(); }}
          onFlyInto={() => setFocusMachineId(selectedMachine.machineId)}
          showReach={reachShown}
          thisVersion={overview?.thisMachine.flujoVersion}
          onTeamStarted={teamStarted}
        />
      );
    }
    if (!selectedSwarm) return null;
    return (
      <SwarmPanel
        key={`${selectedSwarm.machineId}:${selectedSwarm.swarmId}`}
        swarm={selectedSwarm}
        host={selectedMachine}
        machineNames={machineNames}
        selectedMember={selection.kind === 'agent' ? selection.name : null}
        actions={actions}
        onClose={() => setSelection(null)}
        onChanged={changed}
        onNotice={setNotice}
        onSelectMachine={(machineId) => setSelection({ kind: 'machine', machineId })}
        onSelectMember={(name) => setSelection({ kind: 'agent', machineId: selectedSwarm.machineId, swarmId: selectedSwarm.swarmId, name })}
      />
    );
  })();

  const headerActions = (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      {phone ? (
        <Tooltip title={t('fleet.page.accounts')}>
          <IconButton aria-label={t('fleet.page.accounts')} onClick={() => setAccountsOpen(true)} sx={{ width: 44, height: 44, border: 1, borderColor: 'divider' }}>
            <KeyRounded />
          </IconButton>
        </Tooltip>
      ) : (
        <Button variant="outlined" color="inherit" startIcon={<KeyRounded />} onClick={() => setAccountsOpen(true)} sx={{ minHeight: 44 }}>
          {t('fleet.page.accounts')}
        </Button>
      )}
      <Button variant="contained" startIcon={<AddRounded />} onClick={() => setAddMode('invite')} sx={{ minHeight: 44, fontWeight: 750, whiteSpace: 'nowrap' }}>
        {t('fleet.page.addMachine')}
      </Button>
    </Stack>
  );

  const staleBanner = overview && fleet.problem ? (
    <Box sx={{ px: { xs: 1, sm: 1.5, lg: 2 }, pt: 1, flexShrink: 0 }}>
      <FleetProblemAlert
        dense
        severity="warning"
        problem={fleet.problem}
        heading={t('fleet.page.stale', { when: fleet.refreshedAt ? relativeTime(new Date(fleet.refreshedAt).toISOString(), localeInfo.languageTag, t) : t('fleet.time.never') })}
        onRetry={changed}
      />
    </Box>
  ) : null;

  const buildingBanner = overview && machinesInfo.problem ? (
    <Box sx={{ px: { xs: 1, sm: 1.5, lg: 2 }, pt: 1, flexShrink: 0 }}>
      <FleetProblemAlert dense severity="warning" problem={machinesInfo.problem} heading={t('fleet.page.buildingUnreadable')} onRetry={machinesInfo.reload} />
    </Box>
  ) : null;

  const secretsBanner = overview && (overview.secrets?.protection === 'basic' || overview.secrets?.problem) ? (
    <Box sx={{ px: { xs: 1, sm: 1.5, lg: 2 }, pt: 1, flexShrink: 0 }}>
      <FleetSecretsNotice secrets={overview.secrets} onRetry={changed} />
    </Box>
  ) : null;

  const sidebar = overview ? (
    <Stack spacing={2} divider={<Divider flexItem />}>
      <Box>
        <Typography variant="subtitle2" component="h2" sx={{ fontWeight: 780, mb: 1 }}>{t('fleet.page.machines', { count: machines.length })}</Typography>
        <FleetTree overview={overview} selection={selection} onSelect={select} />
      </Box>
      <MachineChangesList onNotice={setNotice} />
      <OutsideAgents onNotice={setNotice} />
      <ActivityFeed events={fleet.events} live={fleet.live} machineNames={machineNames} onSelectMachine={(machineId) => setSelection({ kind: 'machine', machineId })} />
    </Stack>
  ) : null;

  const map = overview ? (
    <Box sx={{ position: 'absolute', inset: 0 }}>
      <FleetMap
        overview={overview}
        selectedId={selectionNodeId(selection)}
        focusMachineId={focusMachineId}
        onSelect={onMapSelect}
        onFocusMachine={setFocusMachineId}
        subscribe={fleet.subscribe}
        insets={insets}
        showMinimap={!phone && !empty}
        backdrop={empty}
      />
    </Box>
  ) : null;

  const waiting = !overview && (
    <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', p: 2, background: 'radial-gradient(ellipse at 50% 40%, #1a2150, #04060f 75%)' }}>
      {fleet.loading && (
        <Stack role="status" aria-live="polite" spacing={1.5} sx={{ alignItems: 'center', color: '#eef0ff' }}>
          <CircularProgress size={34} color="inherit" />
          <Typography>{t('fleet.page.loading')}</Typography>
        </Stack>
      )}
      {!fleet.loading && fleet.problem && (
        <Box sx={{ maxWidth: 560, width: '100%', bgcolor: 'background.paper', borderRadius: 3 }}>
          <FleetProblemAlert problem={fleet.problem} heading={t('fleet.page.loadFailed')} onRetry={changed} />
        </Box>
      )}
    </Box>
  );

  const hero = empty && (
    <Box
      data-testid="fleet-empty-backdrop"
      sx={{
        position: { xs: 'relative', md: 'absolute' },
        inset: { md: `0 ${insets.right}px 0 0` },
        zIndex: 1,
        display: 'grid',
        placeItems: 'center',
        overflow: 'auto',
        background: `radial-gradient(ellipse 62% 48% at 50% 52%, ${alpha('#04060f', 0.82)}, ${alpha('#04060f', 0.5)} 62%, ${alpha('#04060f', 0.12)} 100%)`,
      }}
    >
      <FleetEmptyState onChoose={setAddMode} narrow={panelInset} />
    </Box>
  );

  return (
    <Box sx={{ height: PAGE_HEIGHT, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: { xs: 'auto', md: 'hidden' }, '& > [data-page-header]': { flexShrink: 0 } }} data-testid="fleet-page">
      <PageHeader compact icon={SatelliteAltRounded} titleKey="fleet.page.title" descriptionKey="fleet.page.description" actions={headerActions} />
      {staleBanner}
      {buildingBanner}
      {secretsBanner}
      {phone ? (
        <Stack spacing={1.5} sx={{ px: 1, py: 1, flexShrink: 0 }}>
          <Box
            sx={{
              position: 'relative',
              borderRadius: 3,
              overflow: 'hidden',
              height: empty ? 'auto' : '58dvh',
              minHeight: empty ? 560 : 340,
              bgcolor: '#04060f',
            }}
          >
            {map}
            {waiting}
            {hero}
          </Box>
          {sidebar && <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 3 }}>{sidebar}</Paper>}
          <Drawer
            anchor="bottom"
            open={panelOpen}
            onClose={() => setSelection(null)}
            slotProps={{ paper: { sx: { height: '84dvh', borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden', bgcolor: 'background.paper', backdropFilter: 'none' } } }}
          >
            <Box aria-hidden="true" sx={{ width: 40, height: 4, borderRadius: 2, bgcolor: 'divider', mx: 'auto', mt: 1 }} />
            {panel}
          </Drawer>
        </Stack>
      ) : (
        <Box sx={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '300px minmax(0, 1fr)', gap: 1.5, px: { md: 1.5, lg: 2 }, pt: 1.25, pb: { md: 1.5, lg: 2 } }}>
          <Paper variant="outlined" sx={{ minHeight: 0, overflow: 'auto', p: 1.5, borderRadius: 3.5 }}>
            {sidebar ?? (
              <Stack spacing={1} sx={{ alignItems: 'center', py: 4 }}>
                {fleet.loading && <CircularProgress size={22} aria-label={t('fleet.page.loading')} />}
              </Stack>
            )}
          </Paper>
          <Box
            sx={{
              position: 'relative',
              minHeight: 0,
              borderRadius: 4,
              overflow: 'hidden',
              bgcolor: '#04060f',
              boxShadow: `0 18px 60px ${alpha('#04060f', theme.palette.mode === 'dark' ? 0.6 : 0.28)}`,
            }}
          >
            {map}
            {waiting}
            {hero}
            {panelOpen && (
              <Paper
                key={selectionNodeId(selection) ?? 'panel'}
                elevation={0}
                sx={{
                  position: 'absolute',
                  top: PANEL_GAP,
                  right: PANEL_GAP,
                  bottom: PANEL_GAP,
                  width: PANEL_WIDTH,
                  zIndex: 2,
                  borderRadius: 3.5,
                  overflow: 'hidden',
                  bgcolor: alpha(theme.palette.background.paper, theme.palette.mode === 'dark' ? 0.9 : 0.95),
                  backdropFilter: 'blur(18px)',
                  border: `1px solid ${alpha(theme.palette.divider, 0.8)}`,
                  boxShadow: `0 24px 64px ${alpha('#000', 0.45)}`,
                  animation: `${slideIn} 220ms ease-out`,
                  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
                }}
              >
                {panel}
              </Paper>
            )}
          </Box>
        </Box>
      )}

      <AddMachineDialog
        mode={addMode}
        accounts={overview?.accounts ?? []}
        actions={actions}
        subscribe={fleet.subscribe}
        machineName={machineName}
        onModeChange={setAddMode}
        onClose={() => setAddMode(null)}
        onAccountsChanged={changed}
        onNotice={setNotice}
        onJoined={joined}
        onOpenReach={() => {
          if (!overview) return;
          setReachShown(true);
          setSelection({ kind: 'machine', machineId: overview.thisMachine.machineId });
        }}
      />
      <AccountsDialog
        open={accountsOpen}
        accounts={overview?.accounts ?? []}
        actions={actions}
        onClose={() => setAccountsOpen(false)}
        onChanged={changed}
        onNotice={setNotice}
      />
      <Snackbar
        open={Boolean(notice)}
        message={notice ?? ''}
        autoHideDuration={4_000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        sx={{ top: { xs: 'calc(var(--app-bar-height, 56px) + 72px)', sm: 'calc(var(--app-bar-height, 64px) + 76px)' } }}
      />
    </Box>
  );
}
