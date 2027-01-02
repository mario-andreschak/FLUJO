"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import { CutText, ItemRow, LongList, QuietButton, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaHistoryEntry } from '@/shared/types/enduringAgent';
import { isGoalOpen, tasksThatNeedYou, tasksToCome, workOfNow } from '@/shared/utils/agentWork';
import { useAgentPage } from './AgentContext';
import { nextStepOf, OUTCOME_STATUS, taskStatus } from './agentStatus';
import CanDo from './CanDo';
import RecordLinks from './RecordLinks';
import StuckNote from './StuckNote';
import GoalItem from './tasks/GoalItem';
import GoalSheet from './tasks/GoalSheet';
import InterruptedActions from './tasks/InterruptedActions';
import { useTaskActions } from './tasks/useTaskActions';

const LATEST = 3;

function useWorkTitle() {
  const { t } = useI18n();
  return ({ summaryKind, summary }: PersonaHistoryEntry) => (summaryKind ? t(`agentPage.kind.${summaryKind}`) : summary);
}

function NeedsYou() {
  const { t, tp } = useI18n();
  const titleOf = useWorkTitle();
  const { detail, hrefTo } = useAgentPage();
  const { control, openHref } = useTaskActions();
  const tasks = tasksThatNeedYou(detail);
  const notes = detail.memory.toLookAt;
  const { current } = detail.presentation;
  const asks = current?.outcome === 'waiting' ? current : null;
  if (!asks && tasks.length === 0 && notes === 0) return null;
  return (
    <Section title={t('agentPage.state.needsYou')}>
      {asks ? (
        <ItemRow
          primary={titleOf(asks)}
          secondary={<StatusLabel state="needs-you" label={t('agentPage.waitsForAnswer')} />}
          trailing={<RecordLinks links={asks.recordLinks} />}
        />
      ) : null}
      <LongList items={tasks} itemKey={(task) => task.id} first={LATEST}>
        {(task) => (
          <ItemRow
            href={openHref(task.id)}
            primary={task.title}
            secondary={(
              <StatusLabel
                state="needs-you"
                label={t(task.state === 'overdue' || task.interrupted ? taskStatus(task)!.key : 'agentPage.task.stuck')}
                detail={task.interrupted ? t('agentPage.interruptedHelp') : nextStepOf(task, t)}
              />
            )}
            trailing={(
              <>
                <RecordLinks links={task.recordLinks} />
                {task.interrupted ? <InterruptedActions task={task} /> : task.state === 'blocked' ? (
                  <QuietButton changes size="small" onClick={() => void control(task, 'retry')}>{t('agentPage.goOn')}</QuietButton>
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
  const { t, tp, formatDay, formatDayAndTime } = useI18n();
  const { detail } = useAgentPage();
  const { control, openHref } = useTaskActions();
  const titleOf = useWorkTitle();
  const { current, queuedInputCount } = detail.presentation;
  const goals = new Set(detail.workItems.filter((item) => item.goal).map((item) => item.id));
  const { task: working } = workOfNow(detail.presentation);
  const status = OUTCOME_STATUS[current?.outcome ?? 'working'];
  const next = tasksToCome(detail);
  const started = current ? t('agentPage.since', { time: formatDayAndTime(current.occurredAt) }) : undefined;
  return (
    <Section title={t('agentPage.now')}>
      {working ? (
        <ItemRow
          href={openHref(working.id)}
          primary={working.title}
          secondary={<StatusLabel state={status.state} label={t(status.key)} detail={nextStepOf(working, t) ?? started} />}
          trailing={(
            <>
              <RecordLinks links={current?.recordLinks} />
              {goals.has(working.id) ? null : (
                <>
                  <QuietButton changes size="small" onClick={() => void control(working, 'pause')}>{t('agentPage.pause')}</QuietButton>
                  <QuietButton changes size="small" onClick={() => void control(working, 'stop')}>{t('agentPage.stop')}</QuietButton>
                </>
              )}
            </>
          )}
        />
      ) : current ? (
        <ItemRow
          primary={titleOf(current)}
          secondary={<StatusLabel state={status.state} label={t(status.key)} detail={started} />}
          trailing={<RecordLinks links={current.recordLinks} />}
        />
      ) : <Typography color="textSecondary">{t('agentPage.nothingNow')}</Typography>}
      {next.length > 0 ? (
        <>
          <Typography component="h3" variant="h3" sx={{ mt: 1.5 }}>{t('agentPage.next')}</Typography>
          <LongList items={next} itemKey={(task) => task.id} first={LATEST}>
            {(task) => (
              <ItemRow
                href={openHref(task.id)}
                primary={task.title}
                secondary={task.paused ? <StatusLabel state="paused" label={t('agentPage.state.paused')} /> : undefined}
                trailing={task.paused ? <QuietButton changes size="small" onClick={() => void control(task, 'retry')}>{t('agentPage.goOn')}</QuietButton> : undefined}
              />
            )}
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
      action={<QuietButton changes onClick={() => setOpen(true)}>{t(goals.length > 0 ? 'agentPage.goal.another' : 'agentPage.goal.give')}</QuietButton>}
    >
      {goals.length === 0 ? <Typography color="textSecondary">{t('agentPage.goal.none')}</Typography> : (
        <LongList items={goals} itemKey={(goal) => goal.id} first={LATEST}>
          {(goal) => <GoalItem item={goal} />}
        </LongList>
      )}
      <GoalSheet open={open} onClose={() => setOpen(false)} />
    </Section>
  );
}

function Lately() {
  const { t, formatDay, formatDayAndTime } = useI18n();
  const { detail, hrefTo } = useAgentPage();
  const { openHref } = useTaskActions();
  const done = detail.presentation.tasks.filter((task) => task.state === 'completed').slice(0, LATEST);
  const learned = detail.memory.latest;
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
                    {task.completedAt ? <span>{formatDay(task.completedAt)}</span> : null}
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
                href={hrefTo({ tab: 'memory', section: note.id })}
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
