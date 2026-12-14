'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Chip, Paper, Stack, Tooltip, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FactoryFleet, FactoryFleetColumn, FactoryFleets } from '@/shared/types/factoryFleets';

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
const clip = (value: string, length: number) => value.length > length ? `${value.slice(0, length - 1)}…` : value;

function FleetCard({ fleet }: { fleet: FactoryFleet }) {
  const { t } = useI18n();
  const teams = useMemo(() => fleet.machines.map((machine) => ({ machine, members: fleet.members.filter((member) => member.machine === machine.name) })), [fleet]);
  const stateColor = fleet.state === 'working' ? 'success' : fleet.state === 'starting' ? 'info' : ['not-reporting', 'unavailable'].includes(fleet.state) ? 'warning' : 'default';
  return (
    <Paper variant="outlined" role="region" aria-label={`${t('ultrateam.fleet.label')}: ${fleet.fleetId}`} data-testid={`swarm-fleet-${fleet.fleetId}`} sx={{ p: 1.5, borderRadius: 3 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body1" sx={{ fontWeight: 700 }}>{fleet.fleetId}</Typography>
        <Chip size="small" color={stateColor} label={t(`ultrateam.fleet.state.${fleet.state}` as TranslationKey)} />
        <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 200 }}>
          {t('ultrateam.fleet.summary', { machines: fleet.fleet.machines, agents: fleet.members.length, working: fleet.working, model: fleet.fleet.model ?? '?' })}
        </Typography>
      </Stack>
      {fleet.fleet.goal && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>{fleet.fleet.goal}</Typography>}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {fleet.state !== 'working' && fleet.boardSeenAt ? `${t('ultrateam.fleet.boardSeen', { time: time(fleet.boardSeenAt) })} · ` : ''}
        {fleet.intake ? `${t('ultrateam.fleet.intake', { queue: fleet.intake.queue ?? '?', active: fleet.intake.active })} · ` : ''}
        {t('ultrateam.fleet.lastRound', { time: time(fleet.operator.lastRoundAt) || '?' })}
      </Typography>
      {fleet.operator.problems.map((problem) => <Alert key={problem} severity="warning" sx={{ mt: 0.5, py: 0 }}>{problem}</Alert>)}

      <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.members')}</Typography>
      <Stack spacing={0.5}>
        {teams.map(({ machine, members }) => (
          <Stack key={machine.name} direction="row" spacing={0.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Chip size="small" variant="outlined" color={machine.failing ? 'error' : machine.state === 'started' ? 'success' : 'default'}
              label={t(machine.state === 'started' ? 'ultrateam.fleet.machineOn' : machine.state === 'stopped' ? 'ultrateam.fleet.machineOff' : 'ultrateam.fleet.machineOther',
                { name: machine.name, state: machine.state })} />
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
            <Box key={column} role="list" aria-label={t(`ultrateam.column.${column}` as TranslationKey)}>
              <Typography variant="caption" sx={{ fontWeight: 700 }}>{t(`ultrateam.column.${column}` as TranslationKey)} ({total})</Typography>
              {tasks.length === 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.column.empty')}</Typography>}
              <Stack spacing={0.5}>
                {tasks.slice(0, TASKS_SHOWN).map((task) => (
                  <Paper key={task.taskId} role="listitem" variant="outlined" sx={{ p: 0.75 }}>
                    <Typography variant="caption" sx={{ display: 'block', fontWeight: 600 }}>{clip(task.title || task.taskId, 140)}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {[task.taskId, task.assignee && t('ultrateam.task.by', { name: task.assignee }), task.checklist, task.round && t('ultrateam.task.round', { count: task.round })].filter(Boolean).join(' · ')}
                    </Typography>
                  </Paper>
                ))}
                {total > Math.min(tasks.length, TASKS_SHOWN) && <Typography variant="caption" color="text.secondary">{t('ultrateam.fleet.more', { count: total - Math.min(tasks.length, TASKS_SHOWN) })}</Typography>}
              </Stack>
            </Box>
          );
        })}
      </Box>

      <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.messages')}</Typography>
      {fleet.messages.length === 0 && <Typography variant="caption" color="text.secondary">{t('ultrateam.messages.none')}</Typography>}
      <Stack spacing={0.5}>
        {fleet.messages.slice(-MESSAGES_SHOWN).reverse().map((message) => (
          <Box key={message.messageId}>
            <Typography variant="caption" color="text.secondary">{t('ultrateam.messages.to', { from: message.from, to: message.to })} · {time(message.at)}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{clip(message.text, 400)}</Typography>
          </Box>
        ))}
      </Stack>

      {fleet.feed.length > 0 && (<>
        <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.fleet.feed')}</Typography>
        {fleet.feed.slice(-FEED_SHOWN).reverse().map((line) => (
          <Typography key={`${line.at}-${line.text}`} variant="caption" color="text.secondary" sx={{ display: 'block' }}>{time(line.at)} · {line.text}</Typography>
        ))}
      </>)}
    </Paper>
  );
}

/**
 * FACTORY cloud-lite fleets (a swarm of agent teams on cloud machines) in the Waves "FACTORY" view, each shown like a
 * chat team's card: machines and their members, the board in four columns, the latest messages and the operator's
 * feed. Read only, from FACTORY's fleet view server through this FLUJO's server; live while a fleet works.
 */
export default function SwarmFleetsPanel() {
  const { t } = useI18n();
  const [data, setData] = useState<FactoryFleets | null>(null);
  const [failed, setFailed] = useState(false);
  const [configured, setConfigured] = useState(true);
  const load = useCallback(() => fetch('/api/factory-observatory?fleets', { cache: 'no-store' }).then(async (response) => {
    if (response.ok) { setData(await response.json() as FactoryFleets); setFailed(false); return; }
    const body = await response.json().catch(() => null) as { error?: string } | null;
    if (body?.error === 'FACTORY_NOT_CONFIGURED') setConfigured(false); else setFailed(true);
  }, () => setFailed(true)), []);
  useEffect(() => { void load(); }, [load]);
  const working = Boolean(data?.fleets.some((fleet) => fleet.state === 'working' || fleet.state === 'starting'));
  useInterval(() => { if (document.visibilityState === 'visible') void load(); }, configured ? (working ? WORKING_REFRESH_MS : RESTING_REFRESH_MS) : null);
  if (!configured) return null;
  return (
    <Box data-testid="factory-swarm-fleets" sx={{ mb: 2 }}>
      <Typography variant="h6" sx={{ mb: 1 }}>{t('ultrateam.fleet.title')}</Typography>
      {failed && <Alert severity="warning" sx={{ mb: 1 }}>{t('ultrateam.fleet.unavailable')}{data ? ` ${t('ultrateam.fleet.stale')}` : ''}</Alert>}
      {!data && !failed && <Typography color="text.secondary">{t('ultrateam.fleet.loading')}</Typography>}
      <Stack spacing={1}>
        {(data?.fleets ?? []).map((fleet) => <FleetCard key={fleet.fleetId} fleet={fleet} />)}
      </Stack>
    </Box>
  );
}
