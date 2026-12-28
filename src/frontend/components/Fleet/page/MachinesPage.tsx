'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import Spinner from '@/frontend/components/shared/Spinner';
import { useMachineChanges } from '@/frontend/components/MachineChanges/machineChanges';
import { EmptyState, ListAndDetails, MainButton, MoreMenu, PageLayout, Sheet, TabbedContent, UndoToast, type MoreMenuItem } from '@/frontend/components/ui';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { GoneHere } from '@/frontend/components/trash/Gone';
import NotRead from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useDrawnTogether } from '@/frontend/hooks/useDrawnTogether';
import { useIsReached } from '@/frontend/hooks/useIsReached';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { lazyEssential } from '@/frontend/lazy';
import type { FleetMachineView } from '@/shared/types/fleet';
import { saidBy } from '../problemWords';
import FleetProblemAlert from '../FleetProblemAlert';
import { defaultOpenWindow } from '../openMachine';
import AccountsSheet from '../sheets/AccountsSheet';
import AddSheet from '../sheets/AddSheet';
import FactoryConnection from '../teams/FactoryConnection';
import { factoryTreeSummary, useFactoryTree } from '../teams/useFactoryTree';
import { isBuilding } from '../creations';
import { isReadableOnPhone } from '../map/usePlaces';
import { useFleetAction } from '../useFleetAction';
import MachineList from './MachineList';
import { keyOf, openedOf, sectionsOf, type Entry, type ShownPart } from './machineOrder';
import { didNotWork, machineState, type Shown } from './machineWords';
import Notices from './Notices';
import OpenedDetails from './OpenedDetails';
import type { PageParts } from './pageParts';
import SeveralBar, { SeveralFailed } from './SeveralBar';
import { doingOf, failedOf } from './useMachineActions';
import { useMachinesAddress } from './useMachinesAddress';
import { madeFrom, useMachines } from './useMachines';
import { useOlderTeams } from './useOlderTeams';
import { useChatsOnMachines } from './useChatsOnMachines';
import { useOutsideAgents } from './useOutsideAgents';
import { useSeveralMachines } from './useSeveralMachines';
import { useUnlessUndone } from './useUnlessUndone';

const MachinesMap = lazyEssential(() => import('../map/MachinesMap'), { name: 'MachinesMap', loading: () => <Spinner /> });

const SAID_MS = 8_000;
const VIEWS = ['list', 'map'] as const;

const KINDS_IN_TRASH = ['machine', 'outside-agent'] as const;

/** Every machine FLUJO works on, the teams at work there, and the agents of other programs. */
export default function MachinesPage() {
  const words = useI18n();
  const { t, tp } = words;
  const isReached = useIsReached();
  const address = useMachinesAddress();
  const { fleet, building, creations, machines: allMachines, nameOf } = useMachines();
  const { overview, events, refresh, subscribe } = fleet;
  const factoryTree = useFactoryTree();
  const changesHere = useMachineChanges().length;
  const actions = useFleetAction();
  const unlessUndone = useUnlessUndone(refresh);
  const [said, setSaid] = useState('');
  const [search, setSearch] = useState('');
  const [show, setShow] = useWorkspaceUiPreference<ShownPart>('flujo-ui:machines:show', 'all');
  const [isFactoryOpen, setIsFactoryOpen] = useState(false);
  const outside = useOutsideAgents(setSaid);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  useTimeout(() => setSaid(''), said ? SAID_MS : null, said);

  const thisMachine = overview?.thisMachine;
  const thisId = thisMachine?.machineId;
  const { opened, open } = address;
  const { waitingOn, isWaitingKnown, workingHere } = useChatsOnMachines(thisId);
  const known = [...(overview?.swarms ?? []), ...(factoryTree.snapshot && thisId ? [factoryTreeSummary(factoryTree.snapshot, thisId)] : [])];
  const hasFactory = known.some(({ kind }) => kind === 'factory-fleet');
  const isUnknownTeam = opened?.kind === 'team' && !opened.on && !known.some(({ swarmId }) => swarmId === opened.id);
  const older = useOlderTeams(thisId, show === 'teams' || search !== '' || isUnknownTeam, known);

  const became = opened?.kind === 'machine' ? madeFrom(opened.id, building.info?.creations) : undefined;
  const becomes = useLatest(address.becomes);
  useEffect(() => { if (became) becomes.current({ kind: 'machine', id: became }); }, [became, becomes]);

  const readBuilding = building.reload;
  const refreshAll = useCallback((options?: { fresh?: boolean }) => {
    readBuilding();
    return refresh(options);
  }, [refresh, readBuilding]);
  const several = useSeveralMachines({ actions, refresh: refreshAll, unlessUndone, leave: address.leave });

  const isPhone = useIsSmallWindow();
  const isDrawn = useDrawnTogether(thisMachine !== undefined, !building.loading && outside.isRead && isWaitingKnown);
  const title = t('machines.page.title');
  if (!thisMachine || !isDrawn) {
    return (
      <PageLayout title={title}>
        {fleet.problem ? <NotRead failure={fleet.problem} reason={saidBy(fleet.problem, t, words.locale)} onTryAgain={refresh} /> : <Spinner />}
      </PageLayout>
    );
  }

  const doing = (machine: FleetMachineView) => doingOf(actions, machine);
  const stateOf = (machine: FleetMachineView): Shown => {
    const told = doing(machine);
    if (told) return { state: 'working', text: t(told) };
    const failed = failedOf(machine, thisMachine.flujoVersion);
    return failed ? didNotWork(failed, words) : machineState(machine, words, machine.isThis ? workingHere : undefined);
  };
  const everything = {
    thisMachine,
    machines: allMachines.filter(({ machineId }) => !unlessUndone.isDone(machineId)),
    teams: [...known, ...older.teams],
    outside: outside.agents,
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
    waitingOn,
    isWaitingKnown,
    stateOf,
    open,
    hrefOf: address.hrefOfOpened,
    leave: address.leave,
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
  const { isBeside } = address;
  const goneMachine = isGone && opened.kind === 'machine' ? opened.id : undefined;
  const offersMap = !isPhone || isReadableOnPhone({ ...everything, openKey: opened && keyOf(opened), hrefOf: address.hrefOfOpened, stateOf }, words);
  const isMap = address.isMap && offersMap;
  const shownEntry = openedEntry ?? (isMap || goneMachine ? undefined : entries[0]);
  const openKey = shownEntry && keyOf(openedOf(shownEntry, thisMachine.machineId));
  const isAlone = entries.length === 1;

  const add = <MainButton onClick={() => address.add('choose')}>{t('machines.page.add')}</MainButton>;
  const listsMachines = !isMap && !several.chosen && (show === 'all' || show === 'machines');
  const more: MoreMenuItem[] = [
    ...(listsMachines && overview.machines.length > 1 ? [{ key: 'several', label: t('ui.list.chooseSeveral'), onSelect: () => several.choose([]) }] : []),
    { key: 'accounts', label: t('fleet.accounts.title'), onSelect: address.openAccounts },
    { key: 'agent', label: t('fleet.outside.connect'), onSelect: () => address.add('agent') },
    ...(hasFactory ? [{ key: 'factory', label: t('ultrateam.fleet.connection'), onSelect: () => setIsFactoryOpen(true) }] : []),
    { key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: () => setIsTrashOpen(true) },
  ];
  const sections = sectionsOf(everything, several.chosen ? 'machines' : show, search, words, openKey);
  const choosable = sections.flatMap((section) => section.entries)
    .flatMap((entry) => (entry.kind === 'machine' && !entry.machine.isThis && !isBuilding(entry.machine) ? [entry] : []));
  const list = isMap ? (
    <MachinesMap thisMachine={thisMachine} machines={everything.machines} teams={everything.teams} openKey={openKey} hrefOf={address.hrefOfOpened} onOpen={open} stateOf={stateOf} subscribe={subscribe} />
  ) : (
    <>
      <MachineList
        sections={several.chosen ? [{ key: 'machines', entries: choosable }] : sections}
        thisMachine={thisMachine}
        thisNote={changesHere > 0 ? tp('machines.changesHere', changesHere) : undefined}
        nameOf={nameOf}
        waitingOn={waitingOn}
        stateOf={stateOf}
        openKey={openKey}
        hrefOf={address.hrefOfOpened}
        onSelect={several.chosen ? ({ id }) => several.toggle(id) : open}
        chosen={several.chosen}
        search={search}
        onSearch={setSearch}
        show={several.chosen ? 'machines' : show}
        onShow={(part) => { several.end(); setShow(part); }}
        more={more}
      />
      {several.chosen && <SeveralBar several={several} page={page} listed={choosable.map(({ machine }) => machine)} isBusy={(machine) => doing(machine) !== undefined} thisVersion={thisMachine.flujoVersion} />}
      {isAlone && <EmptyState title={t('machines.page.alone')} action={add} />}
    </>
  );

  const status = <Typography role="status" variant="body2" color="textSecondary">{said}</Typography>;
  const content = (
    <Box sx={{ pt: 2 }}>
      <Notices fleet={fleet} building={building} outsideProblem={outside.problem} />
      {unlessUndone.problem && <Box sx={{ mb: 2 }}><FleetProblemAlert dense problem={unlessUndone.problem} onClose={unlessUndone.forgetProblem} /></Box>}
      {outside.deletion.failed && <Box sx={{ mb: 2 }}><Failed reason={outside.deletion.failed.reason} onClose={outside.deletion.forgetFailure}>{outside.deletion.failed.text}</Failed></Box>}
      {several.failed && <Box sx={{ mb: 2 }}><SeveralFailed failed={several.failed} onClose={several.forgetFailed} /></Box>}
      {isGone && opened.kind !== 'machine' && <Alert severity="info" sx={{ mb: 2 }} onClose={address.close}>{t('magicLink.notFound')}</Alert>}
      <ListAndDetails
        list={list}
        details={goneMachine ? <GoneHere key={goneMachine} kind="machine" id={goneMachine} onBack={() => refreshAll({ fresh: true })} /> : shownEntry && (
          <OpenedDetails
            key={openKey}
            entry={shownEntry}
            page={page}
            address={address}
            onShowOnMap={offersMap && !isMap ? () => address.showMap(true) : undefined}
            creations={creations}
            factoryTree={factoryTree}
            onAgentChanged={outside.put}
            onDeleteAgent={(agent) => { address.leave(agent.id); void outside.deletion.remove([agent]); }}
          />
        )}
        detailsOpen={(openedEntry !== undefined || goneMachine !== undefined) && !isBeside}
        suggested={shownEntry !== undefined}
        onBack={address.close}
      />
    </Box>
  );

  return (
    <PageLayout title={title} action={(isMap || !isAlone) && add}>
      <Box>
        {offersMap ? (
          <TabbedContent
            label={title}
            tabs={VIEWS.map((key) => ({ key, label: t(`machines.page.tab.${key}`) }))}
            selected={isMap ? 'map' : 'list'}
            onSelect={(key) => { several.end(); address.showMap(key === 'map'); }}
            action={(
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
                {status}
                {isMap && <MoreMenu label={t('machines.more', { name: title })} items={more} />}
              </Box>
            )}
          >
            {content}
          </TabbedContent>
        ) : <>{status}{content}</>}
      </Box>
      <AddSheet address={address} page={page} accounts={overview.accounts} building={building} onAgentConnected={outside.put} />
      <AccountsSheet isOpen={address.isAccountsOpen} accounts={overview.accounts} page={page} onChanged={refresh} onClose={address.closeAccounts} />
      {hasFactory && (
        <Sheet open={isFactoryOpen} title={t('ultrateam.fleet.connection')} onClose={() => setIsFactoryOpen(false)}>
          <FactoryConnection fleetIds={known.filter((team) => team.kind === 'factory-fleet' && team.machineId === thisId).map(({ swarmId }) => swarmId)} onSaved={() => { void refresh({ fresh: true }); }} />
        </Sheet>
      )}
      <RecentlyDeletedDialog kind={KINDS_IN_TRASH} open={isTrashOpen} onClose={() => setIsTrashOpen(false)} onRestored={() => Promise.all([outside.load(), refreshAll({ fresh: true })])} />
      <UndoToast endsByItself items={[...unlessUndone.toasts, ...outside.deletion.toasts]} onDismiss={(id) => { unlessUndone.dismiss(id); outside.deletion.dismiss(id); }} />
    </PageLayout>
  );
}
