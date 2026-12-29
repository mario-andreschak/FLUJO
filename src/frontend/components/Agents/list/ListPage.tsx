'use client';

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import Spinner from '@/frontend/components/shared/Spinner';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { ChosenBar, DetailsHead, EmptyState, ListAndDetails, ListTools, MainButton, PageLayout, QuietButton, SecondButton } from '@/frontend/components/ui';
import { GoneHere } from '@/frontend/components/trash/Gone';
import NotRead, { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDrawnTogether } from '@/frontend/hooks/useDrawnTogether';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { Model } from '@/shared/types/model';
import { collectFolders } from '@/utils/shared/cardGrouping';
import type { AgentsNavigation } from '../useAgentsAddress';
import type { useAgents, useAgentsWithMemory } from '../useAgentsData';
import AgentDetails from './AgentDetails';
import { AGENT_VIEWS, agentItems, findItems, folderOf, sectionsOf, type AgentItem, type AgentView } from './agentItems';
import AgentList from './AgentList';
import AgentMenu from './AgentMenu';
import MemoryDetails from './MemoryDetails';
import { useAskFlujoAgents } from './useAskFlujoAgents';

/** What can be done with all chosen agents. */
export interface ForSeveral {
  changeAi: (ids: string[]) => void;
  share: (ids: string[]) => void;
  label: (items: AgentItem[], change: { folder?: string | null; favorite?: boolean }) => void;
  remove: (items: AgentItem[]) => void;
}

export interface ListPageProps {
  navigation: AgentsNavigation;
  list: ReturnType<typeof useAgents>;
  memory: ReturnType<typeof useAgentsWithMemory>;
  models: Model[] | undefined;
  /** Being deleted right now. */
  leaving: ReadonlySet<string>;
  actions: ForSeveral & { chat: (id: string) => void; duplicate: (id: string) => void };
}

const KINDS_IN_TRASH = ['flow', 'persona', 'persona-draft'];

function ForChosen({ items, folders, actions, onDone }: { items: AgentItem[]; folders: string[]; actions: ForSeveral; onDone: () => void }) {
  const { t } = useI18n();
  const [folderAt, setFolderAt] = useState<HTMLElement | null>(null);
  const agents = items.filter(({ kind }) => kind === 'agent');
  const labeled = items.filter(({ kind }) => kind !== 'unfinished');
  const ids = agents.map(({ id }) => id);
  const areAllStarred = labeled.length > 0 && labeled.every(({ isStarred }) => isStarred);
  return (
    <>
      {ids.length > 0 && <QuietButton changes onClick={() => actions.changeAi(ids)}>{t('agents.changeAi')}</QuietButton>}
      {labeled.length > 0 && (
        <>
          <QuietButton changes onClick={() => actions.label(labeled, { favorite: !areAllStarred })}>{t(areAllStarred ? 'ui.list.unstar' : 'ui.list.star')}</QuietButton>
          <QuietButton changes onClick={event => setFolderAt(event.currentTarget)}>{t('ui.list.folder')}</QuietButton>
        </>
      )}
      {ids.length > 0 && <QuietButton changes onClick={() => actions.share(ids)}>{t('agents.shareTogether')}</QuietButton>}
      <QuietButton changes onClick={() => { actions.remove(items); onDone(); }}>{t('ui.list.delete')}</QuietButton>
      <FolderAssignMenu
        anchorEl={folderAt}
        open={folderAt !== null}
        folders={folders}
        onClose={() => setFolderAt(null)}
        onAssign={folder => actions.label(labeled, { folder: folder ?? null })}
      />
    </>
  );
}

/** Somebody who comes back from the page of an agent finds the list where it was. */
function useKeepsItsPlace() {
  const place = useRef(0);
  useLayoutEffect(() => {
    if (place.current) window.scrollTo(0, place.current);
    const remember = () => { place.current = window.scrollY; };
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, []);
}

/** Everything that can answer and work: agents, agents with memory, and those somebody began to make. */
export default function ListPage({ navigation, list, memory, models, leaving, actions }: ListPageProps) {
  const { t } = useI18n();
  useKeepsItsPlace();
  const [search, setSearch] = useState('');
  const [savedView, saveView] = useWorkspaceUiPreference<AgentView>('flujo-ui:agents:view', 'all');
  const view = navigation.isOnlyMemory ? 'memory' : AGENT_VIEWS.includes(savedView) ? savedView : 'all';
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [isTrashOpen, setTrashOpen] = useState(false);
  const [nobodyChose, setNobodyChose] = useState<string>();

  const { at } = list;
  const agents = useMemo(() => list.agents?.map(row => row.isShipped ? { ...row, description: t('agents.flujo.about') } : row), [list.agents, t]);
  const items = useMemo(() => {
    if (!agents || (!memory.found && !memory.failure)) return undefined;
    const names = new Map(models?.map(model => [model.id, nameOfModel(model)]));
    return agentItems({
      agents,
      withMemory: memory.found?.agents ?? [],
      unfinished: memory.found?.unfinished ?? [],
      nameOfAi: id => names.get(id) ?? '…',
    }).filter(({ id }) => !leaving.has(id));
  }, [agents, memory.found, memory.failure, models, leaving]);
  const isDrawn = useDrawnTogether(items !== undefined, models !== undefined);
  const sections = useMemo(() => sectionsOf(findItems(items ?? [], search), view, t('agents.noAi')), [items, search, view, t]);
  const folders = useMemo(() => collectFolders(items ?? [], folderOf), [items]);

  const isPartOf = agents?.find(({ id }) => id === navigation.agent)?.personaId;
  const wanted = items?.find(({ id }) => id === (isPartOf ?? navigation.agent));
  const inView = sections.flatMap(section => section.items);
  // The details stay with the agent they began with, also when another one was used in the meantime and stands first now.
  const first = inView.find(({ id }) => id === nobodyChose) ?? inView[0];
  if (first?.id !== nobodyChose) setNobodyChose(first?.id);
  const open = wanted ?? first;
  const openRow = open && agents?.find(({ id }) => id === open.id);
  useAskFlujoAgents({ agents, search, open: wanted && openRow });

  const goOn = (id: string) => navigation.open({ creating: 'memory', unfinished: id });
  const select = (id: string) => {
    if (!chosen) return navigation.show(id);
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };
  const chooseView = (next: AgentView) => {
    if (navigation.isOnlyMemory) navigation.change({ isOnlyMemory: false });
    saveView(next);
  };
  const add = <MainButton data-tour="new-agent" onClick={() => navigation.open({ creating: 'agent' })}>{t('agents.new')}</MainButton>;
  const more = [
    { key: 'several', label: t('ui.list.chooseSeveral'), onSelect: () => setChosen(new Set()) },
    { key: 'install', label: t('agents.readyMade'), onSelect: () => navigation.open({ creating: 'package' }) },
    { key: 'templates', label: t('agents.templates'), onSelect: () => navigation.open({ creating: 'template' }), onlyLooks: true },
    { key: 'tests', label: t('harness.history'), href: '/harness' },
    { key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: () => setTrashOpen(true), onlyLooks: true },
  ];

  const readAgain = () => Promise.all([list.readAgain(), memory.readAgain()]);
  const goneId = wanted ? undefined : navigation.agent;
  const details = () => {
    if (goneId) return <GoneHere key={goneId} kind="agent" or="memory" id={goneId} onBack={readAgain} />;
    if (!open) return null;
    if (open.kind === 'memory') return <MemoryDetails key={open.id} id={open.id} onDelete={() => actions.remove([open])} />;
    if (open.kind === 'unfinished') {
      return (
        <DetailsHead
          id={`unfinished-${open.id}-title`}
          name={open.name || t('agents.noName')}
          about={t('agents.unfinished')}
        >
          <MainButton onClick={() => goOn(open.id)}>{t('agents.goOn')}</MainButton>
          <SecondButton onClick={() => actions.remove([open])}>{t('ui.list.delete')}</SecondButton>
        </DetailsHead>
      );
    }
    return openRow && (
      <AgentDetails
        key={open.id}
        row={openRow}
        at={at}
        onChat={() => actions.chat(open.id)}
        onEdit={() => navigation.open({ agent: open.id, isPage: true })}
        onAppBack={list.readAgain}
        menu={(
          <AgentMenu
            item={open}
            folders={folders}
            actions={{
              star: () => actions.label([open], { favorite: !open.isStarred }),
              setFolder: folder => actions.label([open], { folder: folder ?? null }),
              duplicate: () => actions.duplicate(open.id),
              remove: () => actions.remove([open]),
            }}
          />
        )}
      />
    );
  };

  const content = () => {
    if (!items || !isDrawn) {
      return list.failure && !agents ? <NotRead failure={list.failure} onTryAgain={list.readAgain} /> : <Spinner />;
    }
    if (items.length === 0 && !goneId) {
      return (
        <Stack sx={{ alignItems: 'center' }}>
          <EmptyState title={t('agents.empty')} action={add} />
          <QuietButton onClick={() => setTrashOpen(true)}>{t('trash.recentlyDeleted')}</QuietButton>
        </Stack>
      );
    }
    return (
      <ListAndDetails
        detailsOpen={wanted !== undefined || goneId !== undefined}
        suggested={open !== undefined}
        onBack={() => navigation.close()}
        list={(
          <>
            <ListTools search={search} found={inView.length} onSearch={setSearch} view={view} views={AGENT_VIEWS.map(key => ({ key, label: t(`agents.view.${key}`) }))} onView={chooseView} more={more} />
            {sections.length === 0 && <Typography color="textSecondary" sx={{ px: 2, py: 3 }}>{t(search ? 'ui.list.nothingFound' : 'agents.noneWithMemory')}</Typography>}
            <AgentList key={view} sections={sections} at={at} openId={goneId ? undefined : open?.id} chosen={chosen} hrefOf={agent => navigation.hrefOf({ agent })} onSelect={select} onGoOn={goOn} />
            {chosen && (
              <ChosenBar count={chosen.size} onAll={inView.every(({ id }) => chosen.has(id)) ? undefined : () => setChosen(new Set([...chosen, ...inView.map(({ id }) => id)]))} onDone={() => setChosen(undefined)}>
                <ForChosen items={items.filter(({ id }) => chosen.has(id))} folders={folders} actions={actions} onDone={() => setChosen(undefined)} />
              </ChosenBar>
            )}
          </>
        )}
        details={details()}
      />
    );
  };

  return (
    <PageLayout title={t('agents.title')} action={items?.length !== 0 && add}>
      <Box sx={{ '& > .MuiAlert-root': { mb: 2 } }}>
        {items && Boolean(list.failure) && <MayBeOld failure={list.failure} onTryAgain={list.readAgain} />}
        {items && Boolean(memory.failure) && <MayBeOld failure={memory.failure} onTryAgain={memory.readAgain}>{t('agents.memoryNotRead')}</MayBeOld>}
        {content()}
      </Box>
      <RecentlyDeletedDialog kind={KINDS_IN_TRASH} open={isTrashOpen} onClose={() => setTrashOpen(false)} onRestored={readAgain} />
    </PageLayout>
  );
}
