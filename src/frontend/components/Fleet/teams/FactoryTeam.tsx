'use client';

import { useId } from 'react';
import { Alert, Box, Button, Link, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { DetailsHead, Fold, GrowingList, ItemRow, QuietButton, Section, StatusLabel, type StatusState } from '@/frontend/components/ui';
import BoardColumns from '@/frontend/components/Ultrateam/BoardColumns';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FactoryFleet, FactoryFleetMemberState, FactoryFleetState, FactoryFleetTask } from '@/shared/types/factoryFleets';
import { clock } from '../page/machineWords';
import FactoryChanges from './FactoryChanges';
import FactoryQueue from './FactoryQueue';
import FactorySettings, { type Ask } from './FactorySettings';
import type { FactoryChange } from './useFactoryRequests';
import { useFactoryTeams } from './useFactoryTeams';

const TEAM_STATES: Partial<Record<FactoryFleetState, StatusState>> = {
  working: 'working', starting: 'working', paused: 'paused', 'not-reporting': 'failed', unavailable: 'failed',
};
const MEMBER_STATES: Partial<Record<FactoryFleetMemberState, StatusState>> = { working: 'working', starting: 'working', broken: 'failed' };

function State({ state, label }: { state?: StatusState; label: string }) {
  return state ? <StatusLabel state={state} label={label} /> : <Typography component="span" variant="body2" color="textSecondary">{label}</Typography>;
}

function TaskRow({ task, team, ask }: { task: FactoryFleetTask; team: FactoryFleet; ask: Ask }) {
  const { t } = useI18n();
  const { taskId, title, assignee, checklist, round, issue } = task;
  const { controls = {}, repo } = team;
  const may = (kind: 'cancel-task' | 'retry-task') => controls[kind]?.available && controls[kind].taskIds?.includes(taskId);
  const about = [taskId, assignee && t('ultrateam.task.by', { name: assignee }), checklist, round && t('ultrateam.task.round', { count: round })].filter(Boolean).join(' · ');
  return (
    <Box component="li" sx={{ py: 0.5 }}>
      <Typography sx={{ overflowWrap: 'anywhere' }}>{title || taskId}</Typography>
      <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>
        {about}
        {issue && ' · '}
        {issue && (repo ? <Link href={`https://github.com/${repo}/issues/${issue}`} target="_blank" rel="noopener noreferrer">{t('ultrateam.fleet.openIssue', { issue })}</Link> : `#${issue}`)}
      </Typography>
      {may('cancel-task') && <QuietButton size="small" sx={{ ml: -1 }} data-testid={`fleet-cancel-${taskId}`} onClick={() => { void ask('cancel-task', { taskId }, t('ultrateam.fleet.kind.cancel-task', { task: taskId })); }}>{t('ultrateam.fleet.taskCancel')}</QuietButton>}
      {may('retry-task') && <QuietButton size="small" sx={{ ml: -1 }} data-testid={`fleet-retry-${taskId}`} onClick={() => { void ask('retry-task', { taskId, freshTeam: true }, t('ultrateam.fleet.kind.retry-task', { task: taskId })); }}>{t('ultrateam.fleet.taskRetry')}</QuietButton>}
    </Box>
  );
}

function MembersByMachine({ team, ask }: { team: FactoryFleet; ask: Ask }) {
  const { t } = useI18n();
  const { clear } = team.controls ?? {};
  return (
    <Stack spacing={1.5}>
      {team.machines.map(({ name, state, failing, failingWhy }) => (
        <div key={name}>
          <Typography component="h3" variant="body2" color="textSecondary" sx={{ fontWeight: 570 }}>
            {t(state === 'started' ? 'ultrateam.fleet.machineOn' : state === 'stopped' ? 'ultrateam.fleet.machineOff' : 'ultrateam.fleet.machineOther', { name, state })}
          </Typography>
          {failing && <StatusLabel state="failed" label={t('ultrateam.fleet.failing', { name })} detail={failingWhy} />}
          {clear?.available && clear.failing?.includes(name) && (
            <QuietButton size="small" data-testid={`fleet-clear-${name}`} onClick={() => { void ask('clear', { machine: name }, `${t('ultrateam.fleet.kind.clear')}: ${name}`); }}>{t('ultrateam.fleet.clear', { name })}</QuietButton>
          )}
          <Box component="ul" sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
            {team.members.filter(({ machine }) => machine === name).map((member) => (
              <li key={member.name}>
                <ItemRow
                  primary={member.name}
                  secondary={[t(`ultrateam.role.${member.role}`), member.task, member.problem ?? member.note].filter(Boolean).join(' · ')}
                  state={<State state={MEMBER_STATES[member.state]} label={t(`ultrateam.member.${member.state}`)} />}
                />
              </li>
            ))}
          </Box>
        </div>
      ))}
    </Stack>
  );
}

function Details({ team, isReadOnly, changes, ask }: { team: FactoryFleet; isReadOnly: boolean; changes: readonly FactoryChange[]; ask: Ask }) {
  const { t, formatNumber, formatDate } = useI18n();
  const id = useId();
  const { fleetId, state, paused, controls, fleet, operator, intake, boardSeenAt, members, messages, feed } = team;
  const at = (iso: string | null | undefined) => (iso ? clock(iso, { formatDate }) : '');
  const isPaused = Boolean(paused) || state === 'paused';
  const toggle = isPaused ? 'resume' : 'pause';
  const count = (kind: string, amount: number) => t('machines.has.count', { kind, count: formatNumber(amount) });
  const facts = [
    state !== 'working' && boardSeenAt && t('ultrateam.fleet.boardSeen', { time: at(boardSeenAt) }),
    intake && t('ultrateam.fleet.intake', { queue: intake.queue ?? '?', active: intake.active }),
    operator.lastRoundAt && t('ultrateam.fleet.lastRound', { time: at(operator.lastRoundAt) }),
  ].filter((fact): fact is string => Boolean(fact));
  return (
    <Stack component="section" aria-labelledby={id} data-testid={`swarm-fleet-${fleetId}`} spacing={2.5}>
      <DetailsHead
        id={id}
        name={fleet.goal || fleetId}
        about={[fleet.goal && fleetId, t('ultrateam.fleet.summary', { machines: fleet.machines, agents: members.length, working: team.working, model: fleet.model ?? '?' })].filter(Boolean).join(' · ')}
      >
        {controls?.[toggle]?.available && (
          <Button variant="outlined" color="inherit" data-testid={`fleet-${toggle}`} onClick={() => { void ask(toggle, isPaused ? {} : { why: t('fleet.swarm.pauseReason') }, t(`ultrateam.fleet.kind.${toggle}`)); }}>
            {t(`ultrateam.fleet.${toggle}`)}
          </Button>
        )}
      </DetailsHead>
      <Stack spacing={0.5}>
        <State state={TEAM_STATES[state]} label={t(`ultrateam.fleet.state.${state}`)} />
        {paused && (
          <Typography variant="body2" color="textSecondary" data-testid="fleet-paused">
            {t('ultrateam.fleet.pausedBy', { by: paused.by ?? '?', time: at(paused.since) || '?', why: paused.why ?? '' })}
            {paused.resuming ? ` ${t('ultrateam.fleet.resuming')}` : !paused.stopped && ` ${t('ultrateam.fleet.pausedStopping')}`}
          </Typography>
        )}
        {facts.map((fact) => <Typography key={fact} variant="body2" color="textSecondary">{fact}</Typography>)}
        {isReadOnly && <Typography variant="body2" color="textSecondary">{t('ultrateam.fleet.readOnly')}</Typography>}
        {operator.problems.map((problem) => <Alert key={problem} severity="warning">{problem}</Alert>)}
        <FactoryChanges changes={changes} />
      </Stack>
      <Section title={t('ultrateam.board')}>
        <BoardColumns items={(column) => team.board.tasks.filter((task) => task.column === column)} countOf={(column) => team.board.counts[column]}>
          {(task) => <TaskRow key={task.taskId} task={task} team={team} ask={ask} />}
        </BoardColumns>
      </Section>
      <div>
        <Fold title={count(t('ultrateam.members'), members.length)}><MembersByMachine team={team} ask={ask} /></Fold>
        {controls && <Fold title={t('ultrateam.fleet.queue')}><FactoryQueue team={team} changes={changes} ask={ask} /></Fold>}
        {controls && <Fold title={t('machines.factory.settings')}><FactorySettings team={team} ask={ask} /></Fold>}
        <Fold title={count(t('ultrateam.messages'), messages.length)}>
          <GrowingList items={messages.toReversed()}>
            {(message) => (
              <Box component="li" key={message.messageId} sx={{ py: 0.5 }}>
                <Typography variant="body2" color="textSecondary">{[t('ultrateam.messages.to', { from: message.from, to: message.to }), at(message.at)].filter(Boolean).join(' · ')}</Typography>
                <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.text}</Typography>
              </Box>
            )}
          </GrowingList>
        </Fold>
        {feed.length > 0 && (
          <Fold title={t('machines.happened.title')}>
            <GrowingList items={feed.toReversed()}>
              {(line) => <Typography component="li" variant="body2" key={`${line.at}-${line.text}`} sx={{ py: 0.25, overflowWrap: 'anywhere' }}>{[at(line.at), line.text, line.by].filter(Boolean).join(' · ')}</Typography>}
            </GrowingList>
          </Fold>
        )}
      </div>
    </Stack>
  );
}

/** A FACTORY team that works on rented machines (#1817): its board first, like every team, with all its controls. */
export default function FactoryTeam({ fleetId }: { fleetId: string }) {
  const { t } = useI18n();
  const { data, problem, changes, file } = useFactoryTeams();
  const team = data?.fleets.find((entry) => entry.fleetId === fleetId);
  return (
    <Stack spacing={1.5}>
      {problem && <Alert severity="warning">{[problem, team && t('ultrateam.fleet.stale')].filter(Boolean).join(' ')}</Alert>}
      {!data && !problem && <Spinner />}
      {data && !team && <Typography>{t('magicLink.notFound')}</Typography>}
      {team && <Details team={team} isReadOnly={!data?.control} changes={changes.filter((change) => change.fleetId === fleetId)} ask={(kind, fields, label) => file(fleetId, kind, fields, label)} />}
    </Stack>
  );
}
