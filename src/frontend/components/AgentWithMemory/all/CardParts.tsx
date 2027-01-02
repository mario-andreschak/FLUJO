'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ownWords } from '@/frontend/i18n/ownWords';
import { useServerNow } from '@/frontend/services/serverClock';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { PersonaCard, PersonaCardGoal } from '@/shared/types/enduringAgent';
import { roundsOfDay } from '@/shared/utils/agentWork';
import { useThisAgent } from '../AgentContext';
import { GOAL_STATUS, nextStepOf } from '../agentStatus';
import AgentMatter, { useMatters } from '../AgentMatters';
import RecordLinks from '../RecordLinks';
import InterruptedActions from '../tasks/InterruptedActions';
import { useTaskActions } from '../tasks/useTaskActions';
import { CardLine, CardPart } from './CardPart';
import styles from './AllAgents.module.css';
import { useNearTime } from './useNearTime';

/** More questions than this would make one card much longer than the ones beside it. */
const AT_MOST = 2;
const EVERY_MINUTE_MS = 60_000;

const chatHref = (id: string) => withWorkspaceUrl(magicLinkPath({ kind: 'conversation', id }));
const automationHref = (id: string) => withWorkspaceUrl(magicLinkPath({ kind: 'automation', id }));

function useTitleOfNow({ current, chatTitle, task }: PersonaCard): string | undefined {
  const { t } = useI18n();
  return task?.title ?? chatTitle ?? (current?.summaryKind ? t(`agentPage.kind.${current.summaryKind}`) : current?.summary);
}

function More({ count, href }: { count: number; href: string }) {
  const { tp } = useI18n();
  return count > 0 ? <QuietButton size="small" href={href} className={styles.more}>{tp('allAgents.more', count)}</QuietButton> : null;
}

function Stuck({ task }: { task: PersonaCard['stuck']['first'][number] }) {
  const { t, formatDay } = useI18n();
  const { control, start, openHref } = useTaskActions();
  const why = task.interrupted ? t('agentPage.interrupted')
    : ownWords(task.goal?.interventionReason, t) ?? nextStepOf(task, t) ?? (task.state === 'overdue' && task.deadline ? t('allAgents.overdueSince', { date: formatDay(task.deadline) }) : undefined);
  return (
    <CardLine href={openHref(task.id)} title={task.title} detail={why}>
      <RecordLinks links={task.recordLinks} />
      {task.interrupted ? <InterruptedActions task={task} /> : (
        <QuietButton changes size="small" onClick={() => void (task.state === 'overdue' ? start(task) : control(task, 'retry'))}>{t('agentPage.goOn')}</QuietButton>
      )}
    </CardLine>
  );
}

/** What only the person can answer or decide, to be done right here. */
export function NeedsYou({ card }: { card: PersonaCard }) {
  const { t, tp } = useI18n();
  const { hrefTo } = useThisAgent();
  const { asks, stuck, current, counts: { notesToLookAt } } = card;
  const matters = useMatters(asks);
  const title = useTitleOfNow(card);
  const waits = current?.outcome === 'waiting' && matters.length === 0;
  const shown = matters.slice(0, AT_MOST);
  const works = stuck.first.slice(0, AT_MOST - shown.length);
  if (!waits && !shown.length && !works.length && !notesToLookAt) return null;
  return (
    <CardPart title={t('agentPage.state.needsYou')}>
      {waits && title !== undefined && (
        <CardLine title={title} detail={t('agentPage.waitsForAnswer')}><RecordLinks links={current.recordLinks} /></CardLine>
      )}
      {shown.map((matter) => <AgentMatter key={matter.id} matter={matter} />)}
      {works.map((task) => <Stuck key={task.id} task={task} />)}
      <More count={matters.length - shown.length + stuck.count - works.length} href={hrefTo({ tab: 'overview' })} />
      {notesToLookAt > 0 && <CardLine href={hrefTo({ tab: 'memory', section: 'look' })} title={tp('agentPage.notesToLookAt', notesToLookAt)} />}
    </CardPart>
  );
}

export function Now({ card }: { card: PersonaCard }) {
  const { t } = useI18n();
  const near = useNearTime();
  const { control, openHref } = useTaskActions();
  const title = useTitleOfNow(card);
  const { current, task } = card;
  const chat = current?.recordLinks.find(({ kind }) => kind === 'conversation');
  if (title === undefined || current?.outcome === 'waiting') return null;
  return (
    <CardPart title={t('agentPage.now')}>
      <CardLine
        href={task ? openHref(task.id) : chat && chatHref(chat.id)}
        title={title}
        detail={current && t('allAgents.since', { time: near(current.occurredAt) })}
      >
        {task && <QuietButton changes size="small" onClick={() => void control(task, 'pause')}>{t('agentPage.pause')}</QuietButton>}
        {(task || !chat) && <RecordLinks links={current?.recordLinks} />}
      </CardLine>
    </CardPart>
  );
}

export function Next({ next, toCome }: Pick<PersonaCard, 'next' | 'toCome'>) {
  const { t } = useI18n();
  const near = useNearTime();
  const { hrefTo } = useThisAgent();
  const { control, openHref } = useTaskActions();
  if (!next && !toCome.count) return null;
  return (
    <CardPart title={t('agentPage.next')}>
      {next && <CardLine href={next.kind === 'automation' ? automationHref(next.id) : openHref(next.id)} title={next.title} detail={near(next.at)} />}
      {toCome.first.map((task) => (
        <CardLine key={task.id} href={openHref(task.id)} title={task.title} detail={task.paused && t('agentPage.state.paused')}>
          {task.paused && <QuietButton changes size="small" onClick={() => void control(task, 'retry')}>{t('agentPage.goOn')}</QuietButton>}
        </CardLine>
      ))}
      <More count={toCome.count - toCome.first.length} href={hrefTo({ tab: 'tasks' })} />
    </CardPart>
  );
}

function useMayStill() {
  const { t } = useI18n();
  const now = useServerNow(EVERY_MINUTE_MS);
  return ({ goal }: PersonaCardGoal) => [
    ...(goal.state === 'active' ? [] : [t(GOAL_STATUS[goal.state].key)]),
    t('allAgents.goalToday', { count: roundsOfDay(goal, now), limit: goal.maxRoundsPerDay }),
    ...(goal.maxRounds === undefined ? [] : [t('allAgents.goalInAll', { count: goal.rounds, limit: goal.maxRounds })]),
  ].join(' · ');
}

export function Goals({ goals }: Pick<PersonaCard, 'goals'>) {
  const { t } = useI18n();
  const { control, openHref } = useTaskActions();
  const mayStill = useMayStill();
  if (!goals.length) return null;
  return (
    <CardPart title={t('agentPage.goal.title')}>
      {goals.map((goal) => (
        <CardLine key={goal.id} href={openHref(goal.id)} title={goal.title} detail={mayStill(goal)}>
          {goal.goal.state === 'paused' && <QuietButton changes size="small" onClick={() => void control(goal, 'retry')}>{t('agentPage.goOn')}</QuietButton>}
        </CardLine>
      ))}
    </CardPart>
  );
}

export function DoneLately({ last }: Pick<PersonaCard, 'last'>) {
  const { t } = useI18n();
  const near = useNearTime();
  const { openHref } = useTaskActions();
  return last ? (
    <CardPart title={t('agentPage.doneLately')}>
      <CardLine href={last.kind === 'task' ? openHref(last.id) : chatHref(last.id)} title={last.title} detail={near(last.at)} />
    </CardPart>
  ) : null;
}

/** How much it has to work with. Each number leads to that part of its page. */
export function Counts({ counts: { notes, apps, abilities } }: Pick<PersonaCard, 'counts'>) {
  const { tp } = useI18n();
  const { hrefTo } = useThisAgent();
  const shown = [
    { count: notes, key: 'allAgents.notes', place: { tab: 'memory' } },
    { count: apps, key: 'allAgents.apps', place: { tab: 'setup', section: 'apps' } },
    { count: abilities, key: 'allAgents.abilities', place: { tab: 'setup', section: 'abilities' } },
  ] as const;
  return (
    <p className={styles.counts}>
      {shown.filter(({ count }) => count > 0).map(({ count, key, place }) => (
        <QuietButton key={key} size="small" href={hrefTo(place)}>{tp(key, count)}</QuietButton>
      ))}
    </p>
  );
}
