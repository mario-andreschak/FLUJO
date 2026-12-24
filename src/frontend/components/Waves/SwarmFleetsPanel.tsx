'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, Link, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { LongList } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FactoryFleet, FactoryFleetColumn, FactoryFleets } from '@/shared/types/factoryFleets';
import FleetConnectionForm from './FleetConnectionForm';
import FleetControls, { ControlButton, FleetChanges, type FileChange } from './FleetControls';
import { useFleetRequests, type FleetChange } from './useFleetRequests';

const WORKING_REFRESH_MS = 10_000;
const RESTING_REFRESH_MS = 30_000;
const TASKS_SHOWN = 8;
const MESSAGES_SHOWN = 8;
const FEED_SHOWN = 5;
const COLUMNS: FactoryFleetColumn[] = ['todo', 'doing', 'review', 'done'];

const time = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
};
const newestFirst = <T,>(items: readonly T[]) => [...items].reverse();

/** Pause with a reason (shown while paused), or resume. */
function PauseControl({ fleet, file }: { fleet: FactoryFleet; file: FileChange }) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState('');
  const controls = fleet.controls ?? {};
  if (fleet.paused || fleet.state === 'paused') {
    return <ControlButton control={controls.resume} variant="contained" testId="fleet-resume"
      onClick={() => void file('resume', {}, t('ultrateam.fleet.kind.resume'))}>{t('ultrateam.fleet.resume')}</ControlButton>;
  }
  if (!asking) return <ControlButton control={controls.pause} color="warning" testId="fleet-pause" onClick={() => setAsking(true)}>{t('ultrateam.fleet.pause')}</ControlButton>;
  return (
    <Stack component="form" direction="row" spacing={1} sx={{ alignItems: 'center' }}
      onSubmit={(event) => { event.preventDefault(); if (!why.trim()) return; void file('pause', { why: why.trim() }, t('ultrateam.fleet.kind.pause')); setAsking(false); setWhy(''); }}>
      <TextField size="small" autoFocus value={why} onChange={(event) => setWhy(event.target.value)} placeholder={t('ultrateam.fleet.pauseWhy')}
        slotProps={{ htmlInput: { maxLength: 300, 'aria-label': t('ultrateam.fleet.pauseWhy') } }} sx={{ minWidth: 240 }} />
      <Button type="submit" size="small" variant="contained" color="warning" disabled={!why.trim()} data-testid="fleet-pause-confirm">{t('ultrateam.fleet.pause')}</Button>
      <Button size="small" onClick={() => { setAsking(false); setWhy(''); }}>{t('ultrateam.fleet.cancel')}</Button>
    </Stack>
  );
}

function FleetCard({ fleet, control, changes, file }: { fleet: FactoryFleet; control: boolean; changes: FleetChange[]; file: FileChange }) {
  const { t } = useI18n();
  const controls = control ? fleet.controls ?? {} : {};
  const cancelable = new Set(controls['cancel-task']?.available ? controls['cancel-task'].taskIds ?? [] : []);
  const retryable = new Set(controls['retry-task']?.available ? controls['retry-task'].taskIds ?? [] : []);
  const failing = new Set(controls.clear?.available ? controls.clear.failing ?? [] : []);
  const teams = useMemo(() => fleet.machines.map((machine) => ({ machine, members: fleet.members.filter((member) => member.machine === machine.name) })), [fleet]);
  const stateColor = fleet.state === 'working' ? 'success' : fleet.state === 'starting' ? 'info' : ['not-reporting', 'unavailable', 'paused'].includes(fleet.state) ? 'warning' : 'default';
  return (
    <Paper variant="outlined" role="region" aria-label={`${t('ultrateam.fleet.label')}: ${fleet.fleetId}`} data-testid={`swarm-fleet-${fleet.fleetId}`} sx={{ p: 1.5, borderRadius: 3 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body1" sx={{ fontWeight: 700 }}>{fleet.fleetId}</Typography>
        <Chip size="small" color={stateColor} label={t(`ultrateam.fleet.state.${fleet.state}` as TranslationKey)} />
        <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 200 }}>
          {t('ultrateam.fleet.summary', { machines: fleet.fleet.machines, agents: fleet.members.length, working: fleet.working, model: fleet.fleet.model ?? '?' })}
        </Typography>
        {control && fleet.controls && <PauseControl fleet={fleet} file={file} />}
      </Stack>
      {fleet.paused && (
        <Alert severity="warning" sx={{ mt: 0.5, py: 0 }} data-testid="fleet-paused">
          {t('ultrateam.fleet.pausedBy', { by: fleet.paused.by ?? '?', time: time(fleet.paused.since) || '?', why: fleet.paused.why ?? '' })}
          {fleet.paused.resuming ? ` ${t('ultrateam.fleet.resuming')}` : !fleet.paused.stopped ? ` ${t('ultrateam.fleet.pausedStopping')}` : ''}
        </Alert>
      )}
      <FleetChanges changes={changes} />
      {!(control && fleet.controls) && fleet.fleet.goal && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>{fleet.fleet.goal}</Typography>}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {fleet.state !== 'working' && fleet.boardSeenAt ? `${t('ultrateam.fleet.boardSeen', { time: time(fleet.boardSeenAt) })} · ` : ''}
        {fleet.intake ? `${t('ultrateam.fleet.intake', { queue: fleet.intake.queue ?? '?', active: fleet.intake.active })} · ` : ''}
        {t('ultrateam.fleet.lastRound', { time: time(fleet.operator.lastRoundAt) || '?' })}
      </Typography>
      {fleet.operator.problems.map((problem) => <Alert key={problem} severity="warning" sx={{ mt: 0.5, py: 0 }}>{problem}</Alert>)}
      {control && fleet.controls && <FleetControls fleet={fleet} file={file} />}

      <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.members')}</Typography>
      <Stack spacing={0.5}>
        {teams.map(({ machine, members }) => (
          <Stack key={machine.name} direction="row" spacing={0.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Chip size="small" variant="outlined" color={machine.failing ? 'error' : machine.state === 'started' ? 'success' : 'default'}
              label={t(machine.state === 'started' ? 'ultrateam.fleet.machineOn' : machine.state === 'stopped' ? 'ultrateam.fleet.machineOff' : 'ultrateam.fleet.machineOther',
                { name: machine.name, state: machine.state })} />
            {machine.failing && <Typography variant="caption" color="error">{t('ultrateam.fleet.failing', { name: machine.name })}</Typography>}
            {failing.has(machine.name) && (
              <Button size="small" variant="outlined" color="error" data-testid={`fleet-clear-${machine.name}`}
                onClick={() => void file('clear', { machine: machine.name }, `${t('ultrateam.fleet.kind.clear')}: ${machine.name}`)}>
                {t('ultrateam.fleet.clear', { name: machine.name })}
              </Button>
            )}
            {members.map((member) => (
              <Tooltip key={member.name} title={member.problem ?? member.note ?? ''}>
                <Chip size="small" variant={member.state === 'working' ? 'filled' : 'outlined'}
                  color={member.state === 'working' ? 'success' : member.state === 'broken' ? 'error' : 'default'}
                  sx={member.state === 'asleep' ? { opacity: 0.6 } : undefined}
                  label={`${member.name} · ${t(`ultrateam.role.${member.role}` as TranslationKey)} · ${t(`ultrateam.member.${member.state}` as TranslationKey)}${member.task ? ` · ${member.task}` : ''}`} />
              </Tooltip>
            ))}
          </Stack>
        ))}
      </Stack>

      <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.board')}</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(4, minmax(0, 1fr))' }, gap: 1 }}>
        {COLUMNS.map((column) => {
          const tasks = fleet.board.tasks.filter((task) => task.column === column);
          const total = fleet.board.counts[column];
          return (
            <Box key={column} sx={{ minWidth: 0 }}>
              <Typography variant="caption" sx={{ fontWeight: 700 }}>{t(`ultrateam.column.${column}` as TranslationKey)} ({total})</Typography>
              {tasks.length === 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.column.empty')}</Typography>}
              {tasks.length > 0 && <LongList items={tasks} itemKey={(task) => task.taskId} step={TASKS_SHOWN} label={t(`ultrateam.column.${column}` as TranslationKey)}>
                {(task) => (
                  <Paper variant="outlined" sx={{ p: 0.75, my: 0.25, overflowWrap: 'anywhere' }}>
                    <Typography variant="caption" sx={{ display: 'block', fontWeight: 600 }}>{task.title || task.taskId}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {[task.taskId, task.assignee && t('ultrateam.task.by', { name: task.assignee }), task.checklist, task.round && t('ultrateam.task.round', { count: task.round })].filter(Boolean).join(' · ')}
                    </Typography>
                    {(task.issue || cancelable.has(task.taskId) || retryable.has(task.taskId)) && (
                      <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.25, alignItems: 'center' }}>
                        {task.issue && fleet.repo && (
                          <Link variant="caption" href={`https://github.com/${fleet.repo}/issues/${task.issue}`} target="_blank" rel="noopener noreferrer">
                            {t('ultrateam.fleet.openIssue', { issue: task.issue })}
                          </Link>
                        )}
                        {task.issue && !fleet.repo && <Typography variant="caption" color="text.secondary">#{task.issue}</Typography>}
                        {cancelable.has(task.taskId) && (
                          <Button size="small" sx={{ minWidth: 0, py: 0 }} data-testid={`fleet-cancel-${task.taskId}`}
                            onClick={() => void file('cancel-task', { taskId: task.taskId }, t('ultrateam.fleet.kind.cancel-task', { task: task.taskId }))}>{t('ultrateam.fleet.taskCancel')}</Button>
                        )}
                        {retryable.has(task.taskId) && (
                          <Button size="small" sx={{ minWidth: 0, py: 0 }} data-testid={`fleet-retry-${task.taskId}`}
                            onClick={() => void file('retry-task', { taskId: task.taskId, freshTeam: true }, t('ultrateam.fleet.kind.retry-task', { task: task.taskId }))}>{t('ultrateam.fleet.taskRetry')}</Button>
                        )}
                      </Stack>
                    )}
                  </Paper>
                )}
              </LongList>}
              {total > tasks.length && <Typography variant="caption" color="text.secondary">{t('ultrateam.fleet.more', { count: total - tasks.length })}</Typography>}
            </Box>
          );
        })}
      </Box>

      <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.messages')}</Typography>
      {fleet.messages.length === 0 && <Typography variant="caption" color="text.secondary">{t('ultrateam.messages.none')}</Typography>}
      <LongList items={newestFirst(fleet.messages)} itemKey={(message) => message.messageId} step={MESSAGES_SHOWN} label={t('ultrateam.messages')}>
        {(message) => (
          <Box sx={{ py: 0.5 }}>
            <Typography variant="caption" color="text.secondary">{t('ultrateam.messages.to', { from: message.from, to: message.to })} · {time(message.at)}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{message.text}</Typography>
          </Box>
        )}
      </LongList>

      {fleet.feed.length > 0 && (<>
        <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.fleet.feed')}</Typography>
        <LongList items={newestFirst(fleet.feed)} itemKey={(line) => `${line.at}-${line.text}`} step={FEED_SHOWN} label={t('ultrateam.fleet.feed')}>
          {(line) => <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{time(line.at)} · {line.text}{line.by ? ` (${line.by})` : ''}</Typography>}
        </LongList>
      </>)}
    </Paper>
  );
}

/**
 * FACTORY cloud-lite fleets (a swarm of agent teams on cloud machines) in the Waves "FACTORY" view, each shown like a
 * chat team's card: machines and their members, the board in four columns, the latest messages and the operator's
 * feed; live while a fleet works. When this FLUJO holds the fleet server's control token the owner also changes the
 * fleet right on its card (pause, size, goal, queue, board tasks, effort; #1817): each change is a request to the
 * fleet's operator, shown as pending until the operator says done or failed.
 */
export default function SwarmFleetsPanel() {
  const { t } = useI18n();
  const [data, setData] = useState<FactoryFleets | null>(null);
  const [failed, setFailed] = useState(false);
  const [localOnly, setLocalOnly] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const load = useCallback(() => fetch('/api/factory-observatory?fleets', { cache: 'no-store' }).then(async (response) => {
    if (response.ok) { setData(await response.json() as FactoryFleets); setFailed(false); setLocalOnly(false); setConfigured(true); return; }
    if (response.status === 403) { setLocalOnly(true); setFailed(false); return; }
    const body = await response.json().catch(() => null) as { error?: string } | null;
    if (body?.error === 'FACTORY_NOT_CONFIGURED') setConfigured(false); else setFailed(true);
  }, () => setFailed(true)), []);
  useEffect(() => { void load(); }, [load]);
  const { changes, file } = useFleetRequests(() => { void load(); });
  const working = Boolean(data?.fleets.some((fleet) => fleet.state === 'working' || fleet.state === 'starting'));
  const waiting = changes.some((change) => !change.finishedAt);
  useInterval(() => { if (document.visibilityState === 'visible') void load(); }, configured && !localOnly ? (working || waiting ? WORKING_REFRESH_MS : RESTING_REFRESH_MS) : null);
  const connection = (
    <Box sx={{ mt: 1 }}>
      <Button size="small" onClick={() => setConnecting((open) => !open)} data-testid="fleet-connection-toggle">
        {configured ? t('ultrateam.fleet.connection') : t('ultrateam.fleet.connect')}
      </Button>
      {connecting && <FleetConnectionForm fleetIds={(data?.fleets ?? []).map((fleet) => fleet.fleetId)} onSaved={() => { void load(); }} />}
    </Box>
  );
  if (!configured) return <Box data-testid="factory-swarm-fleets-setup" sx={{ mb: 2 }}>{connection}</Box>;
  return (
    <Box data-testid="factory-swarm-fleets" sx={{ mb: 2 }}>
      <Typography variant="h6" sx={{ mb: 1 }}>{t('ultrateam.fleet.title')}</Typography>
      {localOnly && <Alert severity="info" sx={{ mb: 1 }}>{t('ultrateam.fleet.localOnly')}</Alert>}
      {failed && !localOnly && <Alert severity="warning" sx={{ mb: 1 }}>{t('ultrateam.fleet.unavailable')}{data ? ` ${t('ultrateam.fleet.stale')}` : ''}</Alert>}
      {!data && !failed && !localOnly && <Typography color="text.secondary">{t('ultrateam.fleet.loading')}</Typography>}
      {data && !data.control && data.fleets.length > 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>{t('ultrateam.fleet.readOnly')}</Typography>}
      <Stack spacing={1}>
        {(data?.fleets ?? []).map((fleet) => (
          <FleetCard key={fleet.fleetId} fleet={fleet} control={Boolean(data?.control)} changes={changes.filter((change) => change.fleetId === fleet.fleetId)}
            file={(kind, fields, label) => file(fleet.fleetId, kind, fields, label)} />
        ))}
      </Stack>
      {connection}
    </Box>
  );
}
