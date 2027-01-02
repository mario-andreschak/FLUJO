"use client";

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Fold, MoreMenu, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ownWords } from '@/frontend/i18n/ownWords';
import { useReachedAt } from '@/frontend/hooks/timing';
import { useServerNow } from '@/frontend/services/serverClock';
import type { PersonaGoalState, PersonaTaskSummary, PersonaWorkItem } from '@/shared/types/enduringAgent';
import { interruptedWork, roundsOfDay } from '@/shared/utils/agentWork';
import { useAgentPage } from '../AgentContext';
import { GOAL_STATUS } from '../agentStatus';
import EarlierVersions from '../EarlierVersions';
import RecordLinks from '../RecordLinks';
import SavedChoice from '../SavedChoice';
import SavedField from '../SavedField';
import { dailyLimitProblem, pauseFromInput, pauseInputValue, pauseProblem, sessionLimitProblem } from './goalLimits';
import InterruptedActions from './InterruptedActions';
import { useTaskActions } from './useTaskActions';

const EVERY_MINUTE_MS = 60_000;

function GoalLimits({ item, goal }: { item: PersonaWorkItem; goal: PersonaGoalState }) {
  const { t } = useI18n();
  const { save } = useTaskActions();
  const set = (part: Parameters<typeof save>[1]['goal']) => save(item.id, { goal: part });
  return (
    <Stack useFlexGap spacing={2}>
      <SavedChoice
        field={`task/${item.id}/ends`}
        label={t('agentPage.goal.ends')}
        stored={goal.completionPolicy ?? 'success_criteria'}
        options={[
          { value: 'success_criteria', label: t('agentPage.goal.endsWhenReached') },
          { value: 'until_stopped', label: t('agentPage.goal.endsWhenStopped') },
        ]}
        save={(completionPolicy) => set({ completionPolicy })}
      />
      <SavedField
        field={`task/${item.id}/reached`}
        label={t('agentPage.goal.reachedWhen')}
        multiline
        minRows={2}
        stored={goal.successCriteria}
        problem={(value) => (value.trim() ? undefined : t('personas.goal.criteriaInvalid'))}
        save={(value) => set({ successCriteria: value.trim() })}
      />
      <SavedField
        field={`task/${item.id}/pause`}
        label={t('agentPage.goal.pause')}
        type="number"
        stored={pauseInputValue(goal.continuationIntervalMs)}
        problem={(value) => pauseProblem(value, t)}
        save={(value) => set({ continuationIntervalMs: pauseFromInput(value) })}
      />
      <SavedField
        field={`task/${item.id}/per-day`}
        label={t('agentPage.goal.perDay')}
        help={t('agentPage.goal.perDayHelp')}
        type="number"
        stored={String(goal.maxRoundsPerDay)}
        problem={(value) => (value ? dailyLimitProblem(value, t) : t('personas.goal.dailyLimitInvalid'))}
        save={(value) => set({ maxRoundsPerDay: Number(value) })}
      />
      <SavedField
        field={`task/${item.id}/at-most`}
        label={t('agentPage.goal.atMost')}
        help={t('agentPage.goal.atMostHelp')}
        type="number"
        stored={goal.maxRounds === undefined ? '' : String(goal.maxRounds)}
        problem={(value) => sessionLimitProblem(value, t)}
        save={(value) => set({ maxRounds: value ? Number(value) : null })}
      />
    </Stack>
  );
}

/** A goal with what it did, what is next and its limits. */
export default function GoalItem({ item, task }: { item: PersonaWorkItem; task?: PersonaTaskSummary }) {
  const { t, tp, formatDayAndTime } = useI18n();
  const { detail } = useAgentPage();
  const { control, remove } = useTaskActions();
  const goal = item.goal!;
  const now = useServerNow(EVERY_MINUTE_MS);
  const sessionDue = useReachedAt(goal.pendingTaskId ? goal.nextRunAt : undefined);
  const summary = task ?? detail.presentation.tasks.find(({ id }) => id === item.id);
  const status = GOAL_STATUS[goal.state];
  const ended = goal.state === 'completed' || goal.state === 'stopped';
  const interrupted = interruptedWork(detail).filter(({ id }) => (
    id === item.id || detail.workItems.find((other) => other.id === id)?.parentGoalId === item.id
  ));
  const at = (time: number) => formatDayAndTime(time);
  const inSession = Boolean(goal.pendingTaskId) && (goal.nextRunAt === undefined || sessionDue);
  const next = goal.state !== 'active' ? undefined
    : inSession ? t('agentPage.goal.inSession')
      : goal.nextRunAt === undefined ? undefined : t('agentPage.goal.nextSession', { date: at(goal.nextRunAt) });
  const step = ownWords(item.nextAction, t);
  const reason = ownWords(goal.interventionReason, t);
  const facts = [
    tp('agentPage.goal.sessions', goal.rounds),
    t('agentPage.goal.today', { count: roundsOfDay(goal, now), limit: goal.maxRoundsPerDay }),
    ...(goal.recoveryCount ? [tp('agentPage.goal.otherWays', goal.recoveryCount)] : []),
    ...(goal.lastProgressAt === undefined ? [] : [t('agentPage.goal.lastProgress', { date: at(goal.lastProgressAt) })]),
  ];
  return (
    <Stack useFlexGap spacing={0.75} sx={{ py: 1.5, minWidth: 0, overflowWrap: 'anywhere' }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography component="h3" variant="h3">{item.title}</Typography>
          <StatusLabel state={status.state} label={t(status.key)} detail={next} />
        </Box>
        <MoreMenu
          label={t('agentPage.more', { name: item.title })}
          items={[
            ...(ended ? [] : [{ key: 'stop', label: t('agentPage.goal.stop'), onSelect: () => void control(item, 'stop') }]),
            { key: 'delete', label: t('ui.delete'), onSelect: () => void remove(item) },
          ]}
        />
      </Box>
      {item.description ? <Typography color="textSecondary">{item.description}</Typography> : null}
      {goal.progressSummary ? <Typography>{goal.progressSummary}</Typography> : null}
      {step && !step.startsWith(reason ?? '\n') ? <Typography>{t('agentPage.task.nextStep', { step })}</Typography> : null}
      {reason ? (
        <Typography color={goal.state === 'needs_input' ? 'warning' : undefined}>
          {goal.state === 'active' ? t('agentPage.goal.waitsButGoesOn', { reason }) : reason}
        </Typography>
      ) : null}
      {interrupted.map((work) => (
        <Box key={work.id} sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}>
          {work.id === item.id ? null : <Typography>{work.title}</Typography>}
          <StatusLabel state="needs-you" label={t('agentPage.interrupted')} detail={t('agentPage.interruptedHelp')} />
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, ml: -1.25 }}><InterruptedActions task={work} /></Box>
        </Box>
      ))}
      <Typography variant="body2" color="textSecondary">{facts.join(' · ')}</Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, ml: -1.25 }}>
        {goal.state === 'active' ? <QuietButton changes size="small" onClick={() => void control(item, 'pause')}>{t('agentPage.pause')}</QuietButton> : null}
        {goal.state !== 'active' && goal.state !== 'completed' && !interrupted.some(({ id }) => id === item.id)
          ? <QuietButton changes size="small" onClick={() => void control(item, 'retry')}>{t('agentPage.goOn')}</QuietButton> : null}
        <RecordLinks links={summary?.recordLinks} />
      </Box>
      {ended ? null : <Fold title={t('agentPage.goal.limits')}><GoalLimits item={item} goal={goal} /></Fold>}
      <EarlierVersions taskId={item.id} updatedAt={item.updatedAt} />
    </Stack>
  );
}
