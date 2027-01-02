'use client';

import { useCallback, useMemo, type ReactNode } from 'react';
import isEqual from 'lodash/isEqual';
import { Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useFocusIsHere, useHeld, usePointerIsHere } from '@/frontend/chat/list/useHeld';
import { addressOf, THE_LIST } from '@/frontend/components/Agents/useAgentsAddress';
import NotRead, { MayBeOld } from '@/frontend/components/shared/NotRead';
import Spinner from '@/frontend/components/shared/Spinner';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { EmptyState, HeadSearch, MainButton, PageLayout, QuietButton, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import { reasonOf } from '@/frontend/utils/request';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { DeletableKind } from '@/shared/types/deletion';
import { AGENT_GROUPS, type AgentGroup, type PersonaCard } from '@/shared/types/enduringAgent';
import { wordSearch } from '@/utils/shared/wordSearch';
import { useAgentFeedback } from '../AgentContext';
import { listHref } from '../agentPlace';
import AgentCard from './AgentCard';
import GroupFilter from './GroupFilter';
import Nobody from './Nobody';
import { UnfinishedCard, UnreadCard } from './SmallCards';
import { useAllAgents, useAllAgentsAddress } from './useAllAgents';
import styles from './AllAgents.module.css';

const NEXT_ONES_EARLY_PX = 800;
const NOBODY: readonly Placed[] = [];

interface Placed {
  card: PersonaCard;
  /** The headline it stands below. */
  under: AgentGroup;
}

interface ToDelete {
  id: string;
  name: string;
  kind: DeletableKind;
}

const newHref = (unfinished?: string) => withWorkspaceUrl(addressOf({ ...THE_LIST, isOnlyMemory: true, creating: 'memory', unfinished }));

/** Each one stays where it is and says what is new. One that is gone makes room, and another one comes later. */
const stayInPlace = (shown: readonly Placed[], next: readonly Placed[]): readonly Placed[] => shown.flatMap(({ card, under }) => {
  const now = next.find((one) => one.card.persona.id === card.persona.id);
  return now ? [{ card: now.card, under }] : [];
});

/** All agents with memory: who needs the person, who is at work and on what, what comes next by itself and what got done. */
export default function AllAgents() {
  const { t, tp } = useI18n();
  const { group, search, showGroup, lookFor, showAll } = useAllAgentsAddress();
  const { read, failure, readAgain, change, showMore } = useAllAgents({ group, search });
  const { problem, forgetProblem, undoItems, dismissUndo, offerUndo } = useAgentFeedback(change);
  const deletion = useDeletion<ToDelete>({
    idOf: ({ id }) => id,
    nameOf: ({ name }) => name || t('agents.noName'),
    kinds: ['agent-with-memory', 'unfinished-agent'],
    kindOf: ({ kind }) => kind,
    countText: (count) => tp('agents.package.flows', count),
    severalText: (count) => tp('agents.deletedSeveral', count),
    failedText: t('trash.deleteFailed'),
    reload: readAgain,
  });
  const removeNow = useLatest(deletion.remove);
  const remove = useCallback((kind: DeletableKind, { id, name }: Pick<ToDelete, 'id' | 'name'>) => void removeNow.current([{ id, name, kind }]), [removeNow]);
  const removeAgent = useCallback((agent: PersonaCard['persona']) => remove('agent-with-memory', agent), [remove]);

  const pointer = usePointerIsHere();
  const focus = useFocusIsHere();
  const newest = useMemo(() => read?.overview.agents.map((card): Placed => ({ card, under: card.groups[0] })) ?? NOBODY, [read]);
  const placed = useHeld(newest, { held: pointer.isHere || focus.isHere, of: read?.of, hold: stayInPlace, isSame: isEqual })
    .filter(({ card }) => !deletion.leaving.has(card.persona.id));
  const end = useMoreOnScroll(showMore, NEXT_ONES_EARLY_PX);

  const { overview, unfinished = [] } = read ?? {};
  const matches = wordSearch(search);
  const begun = group ? [] : unfinished.filter(({ id, payload }) => !deletion.leaving.has(id) && matches(`${payload.name}\n${payload.mission}`));
  const isNobody = overview?.total === 0;
  const isAlone = overview?.total === 1;
  const rest = overview ? overview.counts[group ?? 'all'] - overview.agents.length - overview.unread.length : 0;
  /** The headline of a group stands above its first card, so that the groups follow each other without a gap in a wide window. */
  const cardsOf = (agents: readonly Placed[], isGroup = false) => agents.map(({ card, under }, index) => (
    <li key={card.persona.id}>
      {isGroup && index === 0 && <Typography component="h2" variant="body2" color="textSecondary">{t(`allAgents.group.${under}`)}</Typography>}
      <AgentCard card={card} change={change} offerUndo={offerUndo} onDelete={removeAgent} />
    </li>
  ));
  const begunCards = begun.map((draft) => (
    <li key={draft.id}>
      <UnfinishedCard draft={draft} href={newHref(draft.id)} onDiscard={() => remove('unfinished-agent', { id: draft.id, name: draft.payload.name })} />
    </li>
  ));
  const grid = (cards: ReactNode) => <ul className={styles.grid} data-one={isAlone || undefined}>{cards}</ul>;

  const content = () => {
    if (!overview) return failure ? <NotRead failure={failure} onTryAgain={readAgain} /> : <Spinner />;
    if (isNobody) return <>{begun.length > 0 && grid(begunCards)}<Nobody change={change} newHref={newHref()} /></>;
    if (!placed.length && !begun.length && !overview.unread.length) {
      return (
        <EmptyState
          title={t(search ? 'ui.list.nothingFound' : 'allAgents.nobodyInGroup')}
          action={<QuietButton onClick={showAll}>{t(search ? 'allAgents.clearSearch' : 'allAgents.showAll')}</QuietButton>}
        />
      );
    }
    const [first = [], ...others] = AGENT_GROUPS.map((name) => placed.filter(({ under }) => under === name)).filter(({ length }) => length);
    const cards = group ? cardsOf(placed) : [...cardsOf(first, !isAlone), ...begunCards, ...others.flatMap((agents) => cardsOf(agents, true))];
    return (
      <div {...pointer.handlers} {...focus.handlers}>
        {grid([...cards, ...overview.unread.map(({ id, name }) => <li key={id}><UnreadCard name={name} onTryAgain={readAgain} /></li>)])}
      </div>
    );
  };

  return (
    <PageLayout
      title={t('allAgents.title')}
      back={{ label: t('agentPage.list'), href: listHref() }}
      action={!isNobody && (
        <>
          <HeadSearch label={t('allAgents.search')} typed={search} onTyped={lookFor} says={search && overview ? tp('ui.list.found', overview.counts.all) : undefined} />
          <MainButton href={newHref()}>{t('allAgents.new')}</MainButton>
        </>
      )}
    >
      <div className={styles.page}>
        {overview && Boolean(failure) && <MayBeOld failure={failure} onTryAgain={readAgain} />}
        <Failed reason={deletion.failed?.reason} onClose={deletion.forgetFailure}>{deletion.failed?.text}</Failed>
        <Failed reason={problem ? reasonOf(problem.cause) : undefined} onClose={forgetProblem}>{t('agentPage.failed')}</Failed>
        {overview && !isNobody && (!isAlone || group) && <GroupFilter counts={overview.counts} chosen={group} onChoose={showGroup} />}
        {content()}
        {rest > 0 && <QuietButton ref={end} loading={!showMore} onClick={() => showMore?.()}>{t('ui.showMore', { count: rest })}</QuietButton>}
      </div>
      {deletion.question}
      <UndoToast items={[...deletion.toasts, ...undoItems]} onDismiss={(id) => { deletion.dismiss(id); dismissUndo(id); }} />
    </PageLayout>
  );
}
