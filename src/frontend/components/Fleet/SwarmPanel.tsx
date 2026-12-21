'use client';

import React, { useState } from 'react';
import {
  Alert, Box, Button, ButtonBase, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, LinearProgress, Stack,
  Typography, useMediaQuery,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import CloseRounded from '@mui/icons-material/CloseRounded';
import GroupsRounded from '@mui/icons-material/GroupsRounded';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import PauseRounded from '@mui/icons-material/PauseRounded';
import type { ComponentType } from 'react';
import { useRouter } from 'next/navigation';
import type { FleetMachineView, FleetOpenResult, FleetProblem, FleetSwarmAction, FleetSwarmSummary } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { isRepeatClick } from '@/frontend/utils/repeatClick';
import { FLEET_API } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { MEMBER_STATE_KEYS, SWARM_KIND_KEYS } from './fleetText';
import { loadTeamView, type TeamViewProps } from './teamView';
import { MEMBER_COLORS, memberTone } from './visuals';
import type { FleetActionRunner } from './useFleetAction';

export interface SwarmPanelProps {
  swarm: FleetSwarmSummary;
  host: FleetMachineView;
  machineNames: Map<string, string>;
  selectedMember: string | null;
  actions: FleetActionRunner;
  onClose: () => void;
  onChanged: () => void;
  onNotice: (text: string) => void;
  onSelectMachine: (machineId: string) => void;
  onSelectMember: (name: string) => void;
  openWindow?: (url: string, popup: Window | null) => void;
}

const isPaused = (status: string) => /paus/i.test(status);
const isOver = (status: string) => /(stopp|finish|done|retired|ended|cancel)/i.test(status);

function defaultOpenWindow(url: string, popup: Window | null): void {
  if (popup && !popup.closed) {
    popup.opener = null;
    popup.location.href = url;
    return;
  }
  window.open(url, '_blank', 'noopener');
}

/** A swarm: its members with what each is doing, its board in numbers, and pause, resume, stop and "Open team". */
export default function SwarmPanel({
  swarm, host, machineNames, selectedMember, actions, onClose, onChanged, onNotice, onSelectMachine, onSelectMember, openWindow = defaultOpenWindow,
}: SwarmPanelProps) {
  const { t, tp } = useI18n();
  const router = useRouter();
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [teamView, setTeamView] = useState<ComponentType<TeamViewProps> | null>(null);
  const [opening, setOpening] = useState(false);
  const local = host.isThis && swarm.kind === 'ultrateam';
  const key = (name: string) => `swarm:${swarm.machineId}:${swarm.swarmId}:${name}`;
  const total = swarm.tasks.open + swarm.tasks.working + swarm.tasks.review + swarm.tasks.done;
  const paused = isPaused(swarm.status);
  const over = isOver(swarm.status);

  const control = async (action: FleetSwarmAction) => {
    setProblem(null);
    const result = local
      ? await actions.run(key(action), FLEET_API.team(swarm.swarmId), { method: 'PATCH', body: { action } })
      : await actions.run(key(action), FLEET_API.swarmAction(swarm.swarmId), { method: 'POST', body: { machineId: swarm.machineId, action } });
    setConfirmStop(false);
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    const notices = { pause: 'fleet.swarm.pausedNotice', resume: 'fleet.swarm.resumedNotice', stop: 'fleet.swarm.stoppedNotice' } as const;
    onNotice(t(notices[action], { name: swarm.title }));
    onChanged();
  };

  const openTeam = async () => {
    setProblem(null);
    if (local) {
      setOpening(true);
      const view = await loadTeamView().catch(() => null);
      setOpening(false);
      if (view) {
        setTeamView(() => view);
        return;
      }
      if (swarm.conversationId) router.push(`/chat?conversation=${encodeURIComponent(swarm.conversationId)}`);
      return;
    }
    const popup = typeof window.open === 'function' ? window.open('about:blank', '_blank') : null;
    const path = swarm.conversationId ? `/chat?conversation=${encodeURIComponent(swarm.conversationId)}` : '/automation/waves';
    const result = await actions.run<FleetOpenResult>(key('open'), FLEET_API.machineOpen(swarm.machineId), { method: 'POST', body: { path }, timeoutMs: 2 * 60_000 });
    if (!result.ok || !result.data?.url) {
      popup?.close();
      if (!result.ok) setProblem(result.problem);
      return;
    }
    openWindow(result.data.url, popup);
  };

  const TeamView = teamView;
  return (
    <Box component="section" aria-label={t('fleet.swarm.panelLabel', { name: swarm.title })} data-testid="fleet-swarm-panel" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
      <Box sx={{ px: 2.25, pt: 2, pb: 1.5, borderBottom: 1, borderColor: 'divider', background: `linear-gradient(160deg, ${alpha('#8b7cff', 0.18)}, transparent 70%)` }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
          <Box sx={{ width: 48, height: 48, borderRadius: '14px', display: 'grid', placeItems: 'center', flexShrink: 0, background: 'linear-gradient(145deg, #c4b5fd, #8b7cff 55%, #4c3fc4)', boxShadow: '0 6px 18px rgba(139,124,255,0.4)' }}>
            <GroupsRounded sx={{ color: '#fff' }} />
          </Box>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="h6" component="h2" sx={{ fontWeight: 780, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{swarm.title}</Typography>
            <Stack direction="row" spacing={0.75} useFlexGap sx={{ mt: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
              <Chip size="small" variant="outlined" label={t(SWARM_KIND_KEYS[swarm.kind])} />
              <Chip size="small" color={paused ? 'warning' : over ? 'default' : 'success'} label={swarm.status} />
              <Button size="small" onClick={() => onSelectMachine(host.machineId)} sx={{ textTransform: 'none', minWidth: 0, px: 0.75 }}>
                {t('fleet.swarm.onMachine', { name: host.name })}
              </Button>
            </Stack>
          </Box>
          <IconButton aria-label={t('fleet.panel.close')} onClick={onClose} size="small"><CloseRounded /></IconButton>
        </Stack>
      </Box>

      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', px: 2.25, py: 1.75 }}>
        <Stack spacing={2}>
          {problem && <FleetProblemAlert problem={problem} />}
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Button
              variant="contained"
              startIcon={opening || actions.isPending(key('open')) ? <CircularProgress size={16} color="inherit" /> : <OpenInNewRounded />}
              disabled={opening || actions.isPending(key('open')) || (local && !swarm.conversationId && swarm.kind !== 'ultrateam')}
              onClick={() => { void openTeam(); }}
              sx={{ textTransform: 'none', fontWeight: 700, borderRadius: 2.5 }}
            >
              {local ? t('fleet.swarm.openTeam') : t('fleet.swarm.openOn', { name: host.name })}
            </Button>
            {paused ? (
              <Button variant="outlined" disabled={over || actions.isPending(key('resume'))} startIcon={<ActionIcon.Resume />} onClick={() => { void control('resume'); }} sx={{ textTransform: 'none', fontWeight: 650 }}>
                {t('fleet.swarm.resume')}
              </Button>
            ) : (
              <Button variant="outlined" disabled={over || actions.isPending(key('pause'))} startIcon={<PauseRounded />} onClick={() => { void control('pause'); }} sx={{ textTransform: 'none', fontWeight: 650 }}>
                {t('fleet.swarm.pause')}
              </Button>
            )}
            <Button color="error" disabled={over || actions.isPending(key('stop'))} startIcon={<ActionIcon.Stop />} onClick={() => setConfirmStop(true)} sx={{ textTransform: 'none', fontWeight: 650 }}>
              {t('fleet.swarm.stop')}
            </Button>
          </Stack>

          <Box>
            <Stack direction="row" sx={{ justifyContent: 'space-between', mb: 0.75 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.swarm.board')}</Typography>
              <Typography variant="caption" color="text.secondary">{t('fleet.swarm.doneOf', { done: swarm.tasks.done, total })}</Typography>
            </Stack>
            <LinearProgress variant="determinate" value={total ? (swarm.tasks.done / total) * 100 : 0} sx={{ height: 6, borderRadius: 3, mb: 1 }} aria-label={t('fleet.swarm.progress')} />
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 0.75 }}>
              {([
                ['fleet.swarm.tasks.open', swarm.tasks.open],
                ['fleet.swarm.tasks.working', swarm.tasks.working],
                ['fleet.swarm.tasks.review', swarm.tasks.review],
                ['fleet.swarm.tasks.done', swarm.tasks.done],
              ] as const).map(([label, count]) => (
                <Box key={label} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, px: 1, py: 0.6, textAlign: 'center' }}>
                  <Typography variant="h6" sx={{ fontWeight: 780, lineHeight: 1.1 }}>{count}</Typography>
                  <Typography variant="caption" color="text.secondary" noWrap component="div">{t(label)}</Typography>
                </Box>
              ))}
            </Box>
          </Box>

          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 0.75 }}>{tp('fleet.swarm.members', swarm.members.length)}</Typography>
            <Stack spacing={1} component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }} aria-label={t('fleet.swarm.membersLabel')}>
              {swarm.members.map((member) => {
                const selected = selectedMember === member.name;
                const elsewhere = member.machineId && member.machineId !== swarm.machineId ? machineNames.get(member.machineId) ?? member.machineId : null;
                return (
                  <Box component="li" key={member.name}>
                  <ButtonBase
                    component="div"
                    aria-label={member.name}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelectMember(member.name)}
                    sx={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      border: '1px solid',
                      borderColor: selected ? 'primary.main' : 'divider',
                      borderRadius: 2.5,
                      p: 1.25,
                      bgcolor: selected ? alpha(theme.palette.primary.main, 0.08) : 'transparent',
                    }}
                  >
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                      <Box aria-hidden="true" sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: MEMBER_COLORS[member.state], boxShadow: `0 0 10px ${MEMBER_COLORS[member.state]}` }} />
                      <Typography variant="body2" sx={{ fontWeight: 750, flex: 1, minWidth: 0 }} noWrap>{member.name}</Typography>
                      <Chip size="small" variant="outlined" label={member.role} />
                      <Chip size="small" color={memberTone(member.state)} label={t(MEMBER_STATE_KEYS[member.state])} />
                    </Stack>
                    <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
                      {[member.model, member.effort ? t('fleet.swarm.effort', { effort: member.effort }) : null, elsewhere ? t('fleet.swarm.runsOn', { name: elsewhere }) : null]
                        .filter(Boolean).join(' · ') || t('fleet.swarm.noModel')}
                    </Typography>
                    {member.currentTask && (
                      <Typography variant="body2" sx={{ mt: 0.5 }}>
                        <Box component="span" sx={{ color: 'text.secondary' }}>{t('fleet.swarm.workingOn')} </Box>{member.currentTask}
                      </Typography>
                    )}
                    {member.lastError && (
                      <Alert severity="error" variant="outlined" sx={{ mt: 0.75, py: 0, borderRadius: 2 }}>{member.lastError}</Alert>
                    )}
                  </ButtonBase>
                  </Box>
                );
              })}
            </Stack>
          </Box>
        </Stack>
      </Box>

      <Dialog open={confirmStop} onClose={() => setConfirmStop(false)} maxWidth="xs" fullWidth aria-labelledby="fleet-stop-title">
        <DialogTitle id="fleet-stop-title" sx={{ fontWeight: 750 }}>{t('fleet.swarm.stopTitle', { name: swarm.title })}</DialogTitle>
        <DialogContent><DialogContentText>{t('fleet.swarm.stopBody')}</DialogContentText></DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmStop(false)} autoFocus>{t('fleet.common.cancel')}</Button>
          <Button color="error" variant="contained" disabled={actions.isPending(key('stop'))} onClick={(event) => { if (!isRepeatClick(event)) void control('stop'); }}>
            {t('fleet.swarm.stop')}
          </Button>
        </DialogActions>
      </Dialog>

      {TeamView && (
        <Dialog open onClose={() => setTeamView(null)} fullScreen={phone} fullWidth maxWidth="lg" aria-label={swarm.title}>
          <DialogTitle sx={{ fontWeight: 750, display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box sx={{ flex: 1 }}>{swarm.title}</Box>
            <IconButton aria-label={t('fleet.panel.close')} onClick={() => setTeamView(null)}><CloseRounded /></IconButton>
          </DialogTitle>
          <DialogContent dividers><TeamView teamId={swarm.swarmId} /></DialogContent>
        </Dialog>
      )}
    </Box>
  );
}
