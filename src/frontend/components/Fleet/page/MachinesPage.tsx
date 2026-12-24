'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { useMachineChanges } from '@/frontend/components/MachineChanges/machineChanges';
import { EmptyState, ListAndDetails, MainButton, MoreMenu, PageHead, Sheet, TabbedContent, UndoToast, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import FleetProblemAlert from '../FleetProblemAlert';
import MachinesMap from '../map/MachinesMap';
import { defaultOpenWindow } from '../openMachine';
import AccountsSheet from '../sheets/AccountsSheet';
import AddSheet from '../sheets/AddSheet';
import FactoryConnection from '../teams/FactoryConnection';
import { stoppedTeam } from '../teams/TeamDetails';
import { factoryTreeSummary, useFactoryTree } from '../teams/useFactoryTree';
import { useFleetAction } from '../useFleetAction';
import MachineList from './MachineList';
import { keyOf, openedOf, sectionsOf, type Entry, type ShownPart } from './machineOrder';
import Notices from './Notices';
import OpenedDetails, { removedAgent } from './OpenedDetails';
import type { PageParts } from './pageParts';
import { useMachinesAddress } from './useMachinesAddress';
import { madeFrom, useMachines } from './useMachines';
import { useOlderTeams } from './useOlderTeams';
import { useOpenMatters } from './useOpenMatters';
import { useOutsideAgents } from './useOutsideAgents';
import { useUnlessUndone } from './useUnlessUndone';

const SAID_MS = 8_000;
const VIEWS = ['list', 'map'] as const;

/** Every machine FLUJO works on, the teams at work there, and the agents of other programs. */
export default function MachinesPage() {
  const words = useI18n();
  const { t, tp } = words;
  const address = useMachinesAddress();
  const { fleet, building, creations, machines: allMachines, nameOf } = useMachines();
  const { overview, events, refresh, subscribe } = fleet;
  const outside = useOutsideAgents();
  const factoryTree = useFactoryTree();
  const changesHere = useMachineChanges().length;
  const actions = useFleetAction();
  const unlessUndone = useUnlessUndone(refresh);
  const [said, setSaid] = useState('');
  const [search, setSearch] = useState('');
  const [show, setShow] = useWorkspaceUiPreference<ShownPart>('flujo-ui:machines:show', 'all');
  const [isFactoryOpen, setIsFactoryOpen] = useState(false);
  useTimeout(() => setSaid(''), said ? SAID_MS : null, said);

  const thisMachine = overview?.thisMachine;
  const thisId = thisMachine?.machineId;
  const { opened, open } = address;
  const mattersOf = useOpenMatters(thisId);
  const known = [...(overview?.swarms ?? []), ...(factoryTree.snapshot && thisId ? [factoryTreeSummary(factoryTree.snapshot, thisId)] : [])];
  const isUnknownTeam = opened?.kind === 'team' && !opened.on && !known.some(({ swarmId }) => swarmId === opened.id);
  const older = useOlderTeams(thisId, show === 'teams' || search !== '' || isUnknownTeam, known);

  const became = opened?.kind === 'machine' ? madeFrom(opened.id, building.info?.creations) : undefined;
  const openNow = useLatest(open);
  useEffect(() => { if (became) openNow.current({ kind: 'machine', id: became }); }, [became, openNow]);

  const readBuilding = building.reload;
  const refreshAll = useCallback((options?: { fresh?: boolean }) => {
    readBuilding();
    return refresh(options);
  }, [refresh, readBuilding]);

  const title = t('machines.page.title');
  if (!thisMachine) {
    return (
      <>
        <PageHead title={title} />
        <Box sx={{ mt: 2 }}>
          {fleet.problem
            ? <FleetProblemAlert problem={fleet.problem} heading={t('fleet.page.loadFailed')} onRetry={() => { void refresh(); }} retrying={fleet.loading} />
            : <Spinner />}
        </Box>
      </>
    );
  }

  const everything = {
    thisMachine,
    machines: allMachines.filter(({ machineId }) => !unlessUndone.isDone(machineId)),
    teams: [...known, ...older.teams].map((team) => (unlessUndone.isDone(stoppedTeam(team.swarmId)) ? { ...team, status: 'stopped' } : team)),
    outside: outside.agents.filter(({ id }) => !unlessUndone.isDone(removedAgent(id))),
  };
  const page: PageParts = {
    thisMachine,
    machines: overview.machines,
    teams: everything.teams,
    events,
    subscribe,
    actions,
    unlessUndone,
    nameOf,
    mattersOf,
    open,
    close: address.close,
    refresh: refreshAll,
    say: setSaid,
    openWindow: defaultOpenWindow,
  };

  const entries: Entry[] = [
    ...[thisMachine, ...everything.machines].map((machine): Entry => ({ kind: 'machine', machine })),
    ...everything.teams.map((team): Entry => ({ kind: 'team', team })),
    ...everything.outside.map((agent): Entry => ({ kind: 'outside', agent })),
  ];
  const openedEntry = opened && entries.find((entry) => keyOf(openedOf(entry, thisMachine.machineId)) === keyOf(opened));
  const isReadingStill = building.loading || !outside.isRead || (isUnknownTeam && !older.isRead);
  const isGone = opened && !openedEntry && !became && !isReadingStill;
  const { isMap } = address;
  const shownEntry = openedEntry ?? (isMap ? undefined : entries[0]);
  const openKey = shownEntry && keyOf(openedOf(shownEntry, thisMachine.machineId));
  const isAlone = entries.length === 1;

  const add = <MainButton onClick={() => address.add('choose')}>{t('machines.page.add')}</MainButton>;
  const more: MoreMenuItem[] = [
    { key: 'accounts', label: t('fleet.accounts.title'), onSelect: address.openAccounts },
    { key: 'agent', label: t('fleet.outside.connect'), onSelect: () => address.add('agent') },
    { key: 'factory', label: t('ultrateam.fleet.connection'), onSelect: () => setIsFactoryOpen(true) },
  ];
  const list = isMap ? (
    <MachinesMap thisMachine={thisMachine} machines={everything.machines} teams={everything.teams} openKey={openKey} hrefOf={address.hrefOfOpened} onOpen={open} subscribe={subscribe} />
  ) : (
    <>
      <MachineList
        sections={sectionsOf(everything, show, search, words)}
        thisMachine={thisMachine}
        thisNote={changesHere > 0 ? tp('machines.changesHere', changesHere) : undefined}
        nameOf={nameOf}
        mattersOf={mattersOf}
        openKey={openKey}
        hrefOf={address.hrefOfOpened}
        onOpen={open}
        search={search}
        onSearch={setSearch}
        show={show}
        onShow={setShow}
        more={more}
      />
      {isAlone && <EmptyState title={t('machines.page.alone')} action={add} />}
    </>
  );

  return (
    <>
      <PageHead title={title} action={!isAlone && add} />
      <Box sx={{ mt: 2 }}>
        <TabbedContent
          label={title}
          tabs={VIEWS.map((key) => ({ key, label: t(`machines.page.tab.${key}`) }))}
          selected={isMap ? 'map' : 'list'}
          onSelect={(key) => address.showMap(key === 'map')}
          action={(
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
              <Typography role="status" variant="body2" color="textSecondary">{said}</Typography>
              {isMap && <MoreMenu label={t('machines.more', { name: title })} items={more} />}
            </Box>
          )}
        >
          <Box sx={{ pt: 2 }}>
            <Notices fleet={fleet} building={building} outsideProblem={outside.problem} />
            {unlessUndone.problem && <Box sx={{ mb: 2 }}><FleetProblemAlert dense problem={unlessUndone.problem} /></Box>}
            {isGone && <Alert severity="info" sx={{ mb: 2 }} onClose={address.close}>{t('magicLink.notFound')}</Alert>}
            <ListAndDetails
              list={list}
              details={shownEntry && (
                <OpenedDetails
                  key={openKey}
                  entry={shownEntry}
                  page={page}
                  address={address}
                  creations={creations}
                  factoryTree={factoryTree}
                  onAgentChanged={outside.put}
                  onAgentRemoved={outside.load}
                />
              )}
              detailsOpen={openedEntry !== undefined}
              suggested={shownEntry !== undefined && !openedEntry}
              onBack={address.close}
            />
          </Box>
        </TabbedContent>
      </Box>
      <AddSheet address={address} page={page} accounts={overview.accounts} building={building} onAgentConnected={outside.put} />
      <AccountsSheet isOpen={address.isAccountsOpen} accounts={overview.accounts} page={page} onChanged={refresh} onClose={address.closeAccounts} />
      <Sheet open={isFactoryOpen} title={t('ultrateam.fleet.connection')} onClose={() => setIsFactoryOpen(false)}>
        <FactoryConnection fleetIds={known.filter((team) => team.kind === 'factory-fleet' && team.machineId === thisId).map(({ swarmId }) => swarmId)} onSaved={() => { void refresh({ fresh: true }); }} />
      </Sheet>
      <UndoToast items={unlessUndone.toasts} onDismiss={unlessUndone.dismiss} />
    </>
  );
}
