'use client';

import React, { useEffect, useId, useState } from 'react';
import {
  Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, IconButton, InputLabel, MenuItem, Select, Stack,
  TextField, Tooltip, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import type { FleetMachineView, FleetProblem, FleetTeamStartResult } from '@/shared/types/fleet';
import type { UltrateamModelChoice } from '@/shared/types/ultrateam';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { FLEET_API, fleetRequest, made } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { roleName } from './fleetText';
import {
  MAX_TEAM_MEMBERS, TEAM_ROLES, defaultTeam, teamFormProblems, teamStartRequest, type TeamMemberDraft, type TeamRole,
} from './teamForm';
import type { FleetActionRunner } from './useFleetAction';

export interface StartTeamDialogProps {
  machine: FleetMachineView;
  actions: FleetActionRunner;
  onClose: () => void;
  onStarted: (started: FleetTeamStartResult) => void;
}

const TEAM_TIMEOUT_MS = 3 * 60_000;

/** "Start a team on this machine": a goal and its members, sent to `POST /api/fleet/machines/[id]/teams`. */
export default function StartTeamDialog({ machine, actions, onClose, onStarted }: StartTeamDialogProps) {
  const { t } = useI18n();
  const translate = useLatest(t);
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const [goal, setGoal] = useState('');
  const [members, setMembers] = useState<TeamMemberDraft[]>(defaultTeam);
  const [models, setModels] = useState<{ list: UltrateamModelChoice[] | null; problem: FleetProblem | null }>({ list: null, problem: null });
  const [attempt, setAttempt] = useState(0);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const ids = useId();
  const key = `${machine.machineId}:team`;
  const starting = actions.isPending(key);
  const problems = teamFormProblems(members);

  useEffect(() => {
    let current = true;
    void fleetRequest<{ models?: UltrateamModelChoice[] }>(FLEET_API.teamModels(machine.machineId), { timeoutMs: 40_000 }, translate.current).then((result) => {
      if (!current) return;
      setModels(result.ok ? { list: Array.isArray(result.data?.models) ? result.data.models : [], problem: null } : { list: null, problem: result.problem });
    });
    return () => { current = false; };
  }, [machine.machineId, attempt, translate]);

  const change = (memberKey: number, patch: Partial<TeamMemberDraft>) => {
    setMembers((current) => current.map((member) => (member.key === memberKey ? { ...member, ...patch } : member)));
  };
  const add = () => {
    setMembers((current) => [...current, { key: Math.max(0, ...current.map((member) => member.key)) + 1, name: '', role: 'builder', model: '' }]);
  };
  const remove = (memberKey: number) => setMembers((current) => current.filter((member) => member.key !== memberKey));

  const start = async () => {
    setProblem(null);
    const result = await actions.run<FleetTeamStartResult>(key, FLEET_API.machineTeams(machine.machineId), {
      method: 'POST', body: teamStartRequest(goal, members), timeoutMs: TEAM_TIMEOUT_MS,
    });
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    if (!result.data?.teamId) {
      setProblem(made('INTERNAL', t('fleet.problem.unreadable'), { action: t('fleet.problem.tryAgainAction') }));
      return;
    }
    onStarted(result.data);
  };

  return (
    <Dialog open onClose={starting ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={phone} aria-labelledby={`${ids}-title`}>
      <DialogTitle id={`${ids}-title`} sx={{ fontWeight: 780 }}>{t('fleet.team.title', { name: machine.name })}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">{t('fleet.team.intro', { name: machine.name })}</Typography>
          <TextField
            label={t('fleet.team.goal')}
            placeholder={t('fleet.team.goalExample')}
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            multiline
            minRows={2}
            disabled={starting}
            slotProps={{ htmlInput: { maxLength: 20_000 } }}
          />
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.team.members')}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>{t('fleet.team.membersHelp')}</Typography>
            {models.problem && (
              <Box sx={{ mb: 1 }}>
                <FleetProblemAlert problem={models.problem} dense severity="warning" heading={t('fleet.team.modelsUnreadable')} onRetry={() => setAttempt((value) => value + 1)} />
              </Box>
            )}
            <Stack component="ul" spacing={1.25} sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {members.map((member, index) => (
                <Stack component="li" key={member.key} direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
                  <TextField
                    size="small"
                    label={t('fleet.team.name')}
                    value={member.name}
                    onChange={(event) => change(member.key, { name: event.target.value })}
                    disabled={starting}
                    slotProps={{ htmlInput: { maxLength: 48, spellCheck: false, 'aria-label': t('fleet.team.nameOf', { number: index + 1 }) } }}
                    sx={{ flex: 1, minWidth: 0 }}
                  />
                  <FormControl size="small" sx={{ minWidth: 130 }}>
                    <InputLabel id={`${ids}-role-${member.key}`}>{t('fleet.team.role')}</InputLabel>
                    <Select
                      labelId={`${ids}-role-${member.key}`}
                      label={t('fleet.team.role')}
                      value={member.role}
                      disabled={starting}
                      onChange={(event) => change(member.key, { role: event.target.value as TeamRole })}
                    >
                      {TEAM_ROLES.map((role) => <MenuItem key={role} value={role}>{roleName(role, t)}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <FormControl size="small" sx={{ minWidth: 170, flex: 1 }}>
                    <InputLabel id={`${ids}-model-${member.key}`} shrink>{t('fleet.team.model')}</InputLabel>
                    <Select
                      labelId={`${ids}-model-${member.key}`}
                      notched
                      label={t('fleet.team.model')}
                      value={member.model}
                      disabled={starting || models.list === null}
                      displayEmpty
                      onChange={(event) => change(member.key, { model: String(event.target.value) })}
                      renderValue={(value) => (value ? models.list?.find((model) => model.id === value)?.name ?? value : t('fleet.team.usualModel'))}
                    >
                      <MenuItem value="">{t('fleet.team.usualModel')}</MenuItem>
                      {(models.list ?? []).map((model) => <MenuItem key={model.id} value={model.id}>{model.name}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <Tooltip title={t('fleet.team.remove')}>
                    <span>
                      <IconButton
                        aria-label={t('fleet.team.removeNamed', { name: member.name.trim() || String(index + 1) })}
                        onClick={() => remove(member.key)}
                        disabled={starting || members.length <= 1}
                        size="small"
                      >
                        <ActionIcon.Delete fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                </Stack>
              ))}
            </Stack>
            {models.list === null && !models.problem && (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 1 }}>
                <CircularProgress size={14} aria-hidden="true" />
                <Typography variant="caption" color="text.secondary">{t('fleet.team.modelsLoading', { name: machine.name })}</Typography>
              </Stack>
            )}
            <Button size="small" startIcon={<AddRounded />} onClick={add} disabled={starting || members.length >= MAX_TEAM_MEMBERS} sx={{ mt: 1, textTransform: 'none', fontWeight: 650 }}>
              {t('fleet.team.addMember')}
            </Button>
          </Box>
          {problems.length > 0 && (
            <Box component="ul" data-testid="fleet-team-rules" sx={{ m: 0, pl: 2.5, color: 'warning.main' }}>
              {problems.map((entry) => (
                <Typography component="li" variant="body2" key={`${entry.key}:${String(entry.values?.name ?? '')}`}>{t(entry.key, entry.values)}</Typography>
              ))}
            </Box>
          )}
          {problem && <FleetProblemAlert problem={problem} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={onClose} disabled={starting}>{t('fleet.common.cancel')}</Button>
        <Button
          variant="contained"
          onClick={() => { void start(); }}
          disabled={starting || !goal.trim() || problems.length > 0}
          startIcon={starting ? <CircularProgress size={16} color="inherit" aria-hidden="true" /> : undefined}
        >
          {starting ? t('fleet.team.starting') : t('fleet.team.start')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
