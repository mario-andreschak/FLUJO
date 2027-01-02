"use client";

import React from 'react';
import { ItemRow, MoreMenu, QuietButton, StatusLabel, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaTaskSummary } from '@/shared/types/enduringAgent';
import { goalOf } from '@/shared/utils/agentWork';
import { useAgentPage } from '../AgentContext';
import { nextStepOf, taskStatus } from '../agentStatus';
import RecordLinks from '../RecordLinks';
import InterruptedActions from './InterruptedActions';
import { useTaskActions } from './useTaskActions';

export function useTaskDetail() {
  const { t, formatDay, formatList } = useI18n();
  const { detail } = useAgentPage();
  return (task: PersonaTaskSummary): string => {
    const item = detail.workItems.find(({ id }) => id === task.id);
    const others = formatList(task.blockerTitles);
    const goal = goalOf(item, detail);
    const step = nextStepOf(task, t);
    return [
      task.interrupted ? t('agentPage.interruptedHelp') : '',
      others && task.state !== 'blocked' ? t('agentPage.task.waitsFor', { tasks: others }) : others,
      task.priority === 'normal' ? '' : t('agentPage.task.priority', { priority: t(`personas.priority.${task.priority}`) }),
      task.deadline ? t('agentPage.task.due', { date: formatDay(task.deadline) }) : '',
      goal ? t('agentPage.task.partOf', { goal: goal.title }) : '',
      step ? t('agentPage.task.nextStep', { step }) : '',
    ].filter(Boolean).join(' · ');
  };
}

export default function TaskRow({ task }: { task: PersonaTaskSummary }) {
  const { t } = useI18n();
  const { detail } = useAgentPage();
  const { control, start, complete, remove, openHref } = useTaskActions();
  const describe = useTaskDetail();
  const goal = goalOf(detail.workItems.find(({ id }) => id === task.id), detail);
  const goalState = goal?.goal?.state;
  const goalEnded = goalState === 'completed' || goalState === 'stopped';
  const status = taskStatus(task, goal);
  const about = describe(task);
  const queued = detail.presentation.tasks.filter(({ state, priority }) => state === 'waiting' && priority === task.priority);
  const place = queued.findIndex(({ id }) => id === task.id);
  const active = task.state === 'waiting' || task.state === 'in_progress';
  const ended = task.state === 'completed' || task.state === 'cancelled';
  const item = (key: string, label: string, run: () => Promise<unknown>): MoreMenuItem => ({ key, label, onSelect: () => void run() });

  const main = active ? { label: t('agentPage.pause'), run: () => control(task, 'pause') }
    : goalEnded || task.interrupted || ((task.state === 'ready' || task.state === 'overdue') && goalState && goalState !== 'active') ? null
    : task.state === 'ready' || task.state === 'overdue' ? { label: t('agentPage.task.start'), run: () => start(task) }
      : task.state === 'cancelled' || (task.state === 'blocked' && task.blockerTitles.length === 0)
        ? { label: t('agentPage.goOn'), run: () => control(task, 'retry') }
        : null;
  const menu = [
    ...(place > 0 ? [item('earlier', t('agentPage.task.earlier'), () => control(task, 'move_earlier'))] : []),
    ...(place >= 0 && place < queued.length - 1 ? [item('later', t('agentPage.task.later'), () => control(task, 'move_later'))] : []),
    ...(active ? [item('stop', t('agentPage.stop'), () => control(task, 'stop'))] : []),
    ...(active || ended ? [] : [item('done', t('agentPage.task.markDone'), () => complete(task))]),
    item('delete', t('ui.delete'), () => remove(task)),
  ];

  return (
    <ItemRow
      href={openHref(task.id)}
      primary={task.title}
      secondary={status || about ? (
        <>
          {status ? <StatusLabel state={status.state} label={t(status.key)} detail={about} /> : about}
          {task.resultSummary && ended ? <div>{task.resultSummary}</div> : null}
        </>
      ) : undefined}
      trailing={(
        <>
          {ended ? <RecordLinks links={task.recordLinks} /> : null}
          {task.interrupted && !goalEnded ? <InterruptedActions task={task} /> : null}
          {main ? <QuietButton changes size="small" onClick={() => void main.run()}>{main.label}</QuietButton> : null}
          <MoreMenu label={t('agentPage.more', { name: task.title })} items={menu} />
        </>
      )}
    />
  );
}
