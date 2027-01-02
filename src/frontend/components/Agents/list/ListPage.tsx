'use client';

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Stack } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { ALL_AGENTS } from '@/frontend/components/AgentWithMemory/agentPlace';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import GroupedList from '@/frontend/components/shared/list/GroupedList';
import ItemMenu from '@/frontend/components/shared/list/ItemMenu';
import type { Move } from '@/frontend/components/shared/list/moves';
import { useChoosing } from '@/frontend/components/shared/list/useChoosing';
import { useListOrder } from '@/frontend/components/shared/list/useListOrder';
import { useListLook, useListView } from '@/frontend/components/shared/list/useListView';
import Spinner from '@/frontend/components/shared/Spinner';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { DetailsHead, EmptyState, ListAndDetails, MainButton, PageLayout, QuietButton, SecondButton, type MoreMenuItem } from '@/frontend/components/ui';
import { GoneHere } from '@/frontend/components/trash/Gone';
import NotRead, { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDrawnTogether } from '@/frontend/hooks/useDrawnTogether';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { reasonOf } from '@/frontend/utils/request';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Model } from '@/shared/types/model';
import { collectFolders } from '@/utils/shared/cardGrouping';
import { agentPageAddress, type AgentsNavigation } from '../useAgentsAddress';
import type { useAgents, useAgentsWithMemory } from '../useAgentsData';
import AgentDetails from './AgentDetails';
import { agentItems, agentLens, folderOf, type AgentItem } from './agentItems';
import ListRow from './ListRow';
import MemoryDetails from './MemoryDetails';
import { useAskFlujoAgents } from './useAskFlujoAgents';

/** What can be done with all chosen agents. */
export interface ForSeveral {
  changeAi: (ids: string[]) => void;
  share: (ids: string[]) => void;
  label: (items: AgentItem[], change: { folder?: string | null; favorite?: boolean }, offersUndo?: boolean) => void;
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

const NOTHING: readonly AgentItem[] = [];
const ONLY_MEMORY = { kind: ['memory', 'unfinished'] };
const KINDS_IN_TRASH = ['flow', 'persona', 'persona-draft'];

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
  const look = useListLook('agents', {
    picked: navigation.isOnlyMemory ? ONLY_MEMORY : undefined,
    onPick: () => { if (navigation.isOnlyMemory) navigation.change({ isOnlyMemory: false }); },
  });
  useResetOnChange(navigation.isOnlyMemory, isOnly => { if (isOnly) look.setPicked(ONLY_MEMORY); });
  const order = useListOrder('agents');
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
  const isDrawn = useDrawnTogether(items !== undefined, models !== undefined && order.isRead);
  const lens = useMemo(() => agentLens(t), [t]);
  const view = useListView({ look, items: items ?? NOTHING, lens, rankOf: order.rankOf });
  const folders = useMemo(() => collectFolders(items ?? [], folderOf), [items]);

  const isPartOf = agents?.find(({ id }) => id === navigation.agent)?.personaId;
  const wanted = items?.find(({ id }) => id === (isPartOf ?? navigation.agent));
  const inView = view.shown;
  // The details stay with the agent they began with, also when another one was used in the meantime and stands first now.
  const first = inView.find(({ id }) => id === nobodyChose) ?? inView[0];
  if (first?.id !== nobodyChose) setNobodyChose(first?.id);
  const open = wanted ?? first;
  const openRow = open && agents?.find(({ id }) => id === open.id);
  useAskFlujoAgents({ agents, search: look.search, open: wanted && openRow });

  const goOn = (id: string) => navigation.open({ creating: 'memory', unfinished: id });
  const choosing = useChoosing({ shown: inView.map(({ id }) => id), openId: open?.id, onOpen: navigation.show });
  const menuOf = (chosen: readonly AgentItem[]): MoreMenuItem[] => {
    const ids = chosen.filter(({ kind }) => kind === 'agent').map(({ id }) => id);
    const labeled = chosen.filter(({ kind }) => kind !== 'unfinished');
    const areAllStarred = labeled.every(({ isStarred }) => isStarred);
    const isOneAgent = chosen.length === 1 && ids.length === 1;
    return [
      ...(isOneAgent ? [{ key: 'chat', label: t('agents.chat'), onSelect: () => actions.chat(ids[0]), onlyLooks: true }, { key: 'settings', label: t('ui.list.allSettings'), href: agentPageAddress(ids[0], { isSetup: true }) }] : []),
      ...(ids.length ? [{ key: 'ai', label: t('agents.changeAi'), onSelect: () => actions.changeAi(ids) }] : []),
      ...(labeled.length ? [{ key: 'star', label: t(areAllStarred ? 'ui.list.unstar' : 'ui.list.star'), onSelect: () => actions.label(labeled, { favorite: !areAllStarred }) }] : []),
      ...(isOneAgent ? [{ key: 'duplicate', label: t('ui.list.duplicate'), onSelect: () => actions.duplicate(ids[0]) }, { key: 'share', label: t('agents.share'), href: agentPageAddress(ids[0], { tab: 'share' }) }] : []),
      ...(!isOneAgent && ids.length ? [{ key: 'share', label: t('agents.shareTogether'), onSelect: () => actions.share(ids) }] : []),
      { key: 'delete', label: t('ui.list.delete'), onSelect: () => actions.remove([...chosen]) },
    ];
  };
  const move = (wanted: Move) => {
    const { ids, folder, near } = wanted;
    const filed = folder === undefined ? [] : items?.filter(item => ids.includes(item.id) && item.folder !== folder) ?? [];
    const putBack = near && order.move(view.ownIds(), wanted);
    if (filed.length) actions.label(filed, { folder: folder || null }, false);
    return () => {
      putBack?.();
      Map.groupBy(filed, item => item.folder).forEach((same, before) => actions.label(same, { folder: before || null }, false));
    };
  };
  const moving = { view, folders, onMove: move, canMove: ({ kind }: AgentItem) => kind !== 'unfinished' };
  const add = <MainButton data-tour="new-agent" onClick={() => navigation.open({ creating: 'agent' })}>{t('agents.new')}</MainButton>;
  const hasMemory = navigation.isOnlyMemory || items?.some(({ kind }) => kind !== 'agent');
  const more = [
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
          <ItemMenu {...moving} item={open} name={open.name} menuOf={menuOf} link={{ kind: 'flow', id: open.id }} />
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
          <GroupedList
            {...moving}
            choosing={choosing}
            openId={goneId ? undefined : open?.id}
            menuOf={menuOf}
            more={more}
          >
            {(item, row) => <ListRow item={item} at={at} href={navigation.hrefOf({ agent: item.id })} onGoOn={() => goOn(item.id)} {...row} />}
          </GroupedList>
        )}
        details={details()}
      />
    );
  };

  return (
    <PageLayout title={t('agents.title')} action={items?.length !== 0 && <>{hasMemory && <QuietButton href={withWorkspaceUrl(ALL_AGENTS)}>{t('agentPage.allWithMemory')}</QuietButton>}{add}</>}>
      <Box sx={{ '& > .MuiAlert-root': { mb: 2 } }}>
        {items && Boolean(list.failure) && <MayBeOld failure={list.failure} onTryAgain={list.readAgain} />}
        <Failed reason={order.notSaved === undefined ? undefined : reasonOf(order.notSaved)} onClose={order.forgetNotSaved}>{t('agents.notChanged')}</Failed>
        {items && Boolean(memory.failure) && <MayBeOld failure={memory.failure} onTryAgain={memory.readAgain}>{t('agents.memoryNotRead')}</MayBeOld>}
        {content()}
      </Box>
      <RecentlyDeletedDialog kind={KINDS_IN_TRASH} open={isTrashOpen} onClose={() => setTrashOpen(false)} onRestored={readAgain} />
    </PageLayout>
  );
}
