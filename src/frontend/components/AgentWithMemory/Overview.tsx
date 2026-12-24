"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import { CutText, ItemRow, LongList, QuietButton, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAgentPage } from './AgentContext';
import { isGoalOpen, notesToLookAt, tasksThatNeedYou } from './agentStatus';
import CanDo from './CanDo';
import RecordLinks from './RecordLinks';
import StuckNote from './StuckNote';
import GoalItem from './tasks/GoalItem';
import GoalSheet from './tasks/GoalSheet';
import { useTaskActions } from './tasks/useTaskActions';

const LATEST = 3;

function NeedsYou() {
  const { t, tp } = useI18n();
  const { detail, hrefTo } = useAgentPage();
  const { control, openHref } = useTaskActions();
  const tasks = tasksThatNeedYou(detail);
  const notes = notesToLookAt(detail);
  if (tasks.length === 0 && notes === 0) return null;
  return (
    <Section title={t('agentPage.state.needsYou')}>
      <LongList items={tasks} itemKey={(task) => task.id} step={LATEST}>
        {(task) => (
          <ItemRow
            href={openHref(task.id)}
            primary={task.title}
            secondary={(
              <StatusLabel
                state="needs-you"
                label={t(task.state === 'overdue' ? 'personas.taskState.overdue' : 'agentPage.task.stuck')}
                detail={task.nextAction}
              />
            )}
            trailing={(
              <>
                <RecordLinks links={task.recordLinks} />
                {task.state === 'blocked' ? (
                  <QuietButton size="small" onClick={() => void control(task, 'retry')}>{t('agentPage.goOn')}</QuietButton>
                ) : null}
              </>
            )}
          />
        )}
      </LongList>
      {notes > 0 ? (
        <ItemRow
          href={hrefTo({ tab: 'memory', section: 'look' })}
          primary={tp('agentPage.notesToLookAt', notes)}
          secondary={t('agentPage.notesToLookAtHelp')}
        />
      ) : null}
    </Section>
  );
}

function Now() {
  const { t, tp, formatDate } = useI18n();
  const { detail } = useAgentPage();
  const { control, openHref } = useTaskActions();
  const { current, tasks, queuedInputCount } = detail.presentation;
  const goals = new Set(detail.workItems.filter((item) => item.goal).map((item) => item.id));
  const working = tasks.find((task) => task.state === 'in_progress');
  const next = tasks.filter((task) => task.state === 'waiting');
  const started = current ? t('agentPage.since', { time: formatDate(current.occurredAt, { dateStyle: 'medium', timeStyle: 'short' }) }) : undefined;
  return (
    <Section title={t('agentPage.now')}>
      {working ? (
        <ItemRow
          href={openHref(working.id)}
          primary={working.title}
          secondary={<StatusLabel state="working" label={t('agentPage.state.working')} detail={working.nextAction ?? started} />}
          trailing={goals.has(working.id) ? undefined : (
            <>
              <QuietButton size="small" onClick={() => void control(working, 'pause')}>{t('agentPage.pause')}</QuietButton>
              <QuietButton size="small" onClick={() => void control(working, 'stop')}>{t('agentPage.stop')}</QuietButton>
            </>
          )}
        />
      ) : current ? (
        <ItemRow
          primary={current.summaryKind ? t(`agentPage.kind.${current.summaryKind}`) : current.summary}
          secondary={<StatusLabel state="working" label={t('agentPage.state.working')} detail={started} />}
          trailing={<RecordLinks links={current.recordLinks} />}
        />
      ) : <Typography color="textSecondary">{t('agentPage.nothingNow')}</Typography>}
      {next.length > 0 ? (
        <>
          <Typography component="h3" variant="h3" sx={{ mt: 1.5 }}>{t('agentPage.next')}</Typography>
          <LongList items={next} itemKey={(task) => task.id} step={LATEST}>
            {(task) => <ItemRow href={openHref(task.id)} primary={task.title} />}
          </LongList>
        </>
      ) : null}
      {queuedInputCount > 0 ? (
        <Typography color="textSecondary" sx={{ mt: 1 }}>{tp('agentPage.messagesWait', queuedInputCount)}</Typography>
      ) : null}
    </Section>
  );
}

function Goals() {
  const { t } = useI18n();
  const { detail } = useAgentPage();
  const [open, setOpen] = useState(false);
  const goals = detail.workItems.filter(isGoalOpen);
  return (
    <Section
      title={t('agentPage.goal.title')}
      action={<QuietButton onClick={() => setOpen(true)}>{t(goals.length > 0 ? 'agentPage.goal.another' : 'agentPage.goal.give')}</QuietButton>}
    >
      {goals.length === 0 ? <Typography color="textSecondary">{t('agentPage.goal.none')}</Typography> : (
        <LongList items={goals} itemKey={(goal) => goal.id} step={LATEST}>
          {(goal) => <GoalItem item={goal} />}
        </LongList>
      )}
      <GoalSheet open={open} onClose={() => setOpen(false)} />
    </Section>
  );
}

function Lately() {
  const { t, formatDate } = useI18n();
  const { detail, hrefTo } = useAgentPage();
  const { openHref } = useTaskActions();
  const done = detail.presentation.tasks.filter((task) => task.state === 'completed').slice(0, LATEST);
  const learned = detail.memoryItems
    .filter((note) => note.status === 'active' || note.status === 'candidate')
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, LATEST);
  return (
    <>
      {done.length > 0 ? (
        <Section title={t('agentPage.doneLately')}>
          <LongList items={done} itemKey={(task) => task.id}>
            {(task) => (
              <ItemRow
                href={openHref(task.id)}
                primary={task.title}
                secondary={(
                  <>
                    {task.resultSummary ? <CutText lines={3} variant="body2">{task.resultSummary}</CutText> : null}
                    {task.completedAt ? <span>{formatDate(task.completedAt, { dateStyle: 'medium' })}</span> : null}
                  </>
                )}
                trailing={<RecordLinks links={task.recordLinks} />}
              />
            )}
          </LongList>
        </Section>
      ) : null}
      {learned.length > 0 ? (
        <Section
          title={t('agentPage.learnedLately')}
          action={<QuietButton href={hrefTo({ tab: 'memory' })}>{t('agentPage.wholeMemory')}</QuietButton>}
        >
          <LongList items={learned} itemKey={(note) => note.id}>
            {(note) => (
              <ItemRow
                primary={<CutText lines={2}>{note.content}</CutText>}
                secondary={note.status === 'candidate' ? t('agentPage.memory.waitsForLook') : undefined}
              />
            )}
          </LongList>
        </Section>
      ) : null}
    </>
  );
}

export default function Overview() {
  const { t } = useI18n();
  const { detail, hrefTo } = useAgentPage();
  const { mission } = detail.persona;
  return (
    <Stack spacing={3}>
      <StuckNote />
      {mission
        ? <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{mission}</Typography>
        : (
          <Typography color="textSecondary">
            {t('agentPage.noMission')}
            <QuietButton href={hrefTo({ tab: 'setup' })}>{t('agentPage.sayWhatFor')}</QuietButton>
          </Typography>
        )}
      <NeedsYou />
      <Goals />
      <Now />
      <Lately />
      <CanDo />
      <AllowanceBar entity={{ kind: 'personas', id: detail.persona.id }} />
    </Stack>
  );
}
