"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { RecentlyDeletedMenu } from '@/frontend/components/trash/TrashActions';
import { EmptyState, Fold, LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { writeAddress } from '@/frontend/hooks/useSearchOf';
import type { PersonaTaskSummary } from '@/shared/types/enduringAgent';
import { isGoalOpen } from '@/shared/utils/agentWork';
import { useAgentPage } from '../AgentContext';
import GoalItem from './GoalItem';
import GoalSheet from './GoalSheet';
import NewTaskSheet from './NewTaskSheet';
import TaskRow from './TaskRow';
import TaskSheet from './TaskSheet';
import { useTaskActions } from './useTaskActions';

const hasEnded = (task: PersonaTaskSummary) => task.state === 'completed' || task.state === 'cancelled';

export default function Tasks({ section }: { section?: string }) {
  const { t } = useI18n();
  const { id: agentId, detail, reload, showEndedTasks, hrefTo } = useAgentPage();
  const { openHref } = useTaskActions();
  const [adding, setAdding] = useState<'task' | 'goal' | null>(null);
  const items = new Map(detail.workItems.map((item) => [item.id, item]));
  const goals = detail.workItems.filter(isGoalOpen);
  const tasks = detail.presentation.tasks.filter((task) => !hasEnded(task) && !items.get(task.id)?.goal);
  const ended = detail.presentation.tasks.filter(hasEnded);
  const selected = section ? items.get(section) : undefined;
  const newTask = <QuietButton changes onClick={() => setAdding('task')}>{t('agentPage.task.new')}</QuietButton>;
  const newGoal = <QuietButton changes onClick={() => setAdding('goal')}>{t(goals.length > 0 ? 'agentPage.goal.another' : 'agentPage.goal.give')}</QuietButton>;
  const deleted = <RecentlyDeletedMenu kind="persona-task" ownerId={agentId} onRestored={reload} />;
  const row = (task: PersonaTaskSummary) => {
    const item = items.get(task.id);
    return item?.goal ? <GoalItem item={item} task={task} /> : <TaskRow task={task} />;
  };

  return (
    <Stack spacing={3}>
      {goals.length === 0 && tasks.length === 0 ? (
        <EmptyState
          title={t('agentPage.task.none')}
          description={t('agentPage.task.noneHelp')}
          example={t('agentPage.goal.example')}
          action={<Stack direction="row" sx={{ flexWrap: 'wrap', justifyContent: 'center' }}>{newTask}{newGoal}{deleted}</Stack>}
        />
      ) : (
        <>
          <Section title={t('agentPage.tab.tasks')} description={t('agentPage.task.noneHelp')} action={<>{newTask}{deleted}</>}>
            {tasks.length > 0
              ? <LongList items={tasks} itemKey={(task) => task.id}>{row}</LongList>
              : <Typography color="textSecondary">{t('agentPage.task.noOpen')}</Typography>}
          </Section>
          <Section title={t('agentPage.goal.title')} action={newGoal}>
            {goals.length > 0
              ? <LongList items={goals} itemKey={(goal) => goal.id}>{(goal) => <GoalItem item={goal} />}</LongList>
              : <Typography color="textSecondary">{t('agentPage.goal.none')}</Typography>}
          </Section>
        </>
      )}
      {ended.length > 0 ? (
        <Fold title={t('agentPage.task.ended', { count: ended.length })}>
          <LongList items={ended} itemKey={(task) => task.id} label={t('agentPage.state.done')} onMore={showEndedTasks}>{row}</LongList>
        </Fold>
      ) : null}
      <NewTaskSheet
        open={adding === 'task'}
        onClose={() => setAdding(null)}
        onAdded={(task) => {
          setAdding(null);
          writeAddress('pushState', openHref(task.id));
        }}
      />
      <GoalSheet open={adding === 'goal'} onClose={() => setAdding(null)} />
      <TaskSheet
        item={selected}
        onClose={() => writeAddress('replaceState', hrefTo({ tab: 'tasks' }))}
      />
    </Stack>
  );
}
