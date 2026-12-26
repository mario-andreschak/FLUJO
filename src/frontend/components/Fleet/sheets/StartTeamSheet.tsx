'use client';

import { useEffect, useState } from 'react';
import { Box, IconButton, MenuItem, Stack, Typography } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { Field, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsShown } from '@/frontend/hooks/useIsShown';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { FleetMachineView, FleetProblem, FleetTeamStartResult } from '@/shared/types/fleet';
import type { UltrateamChoices } from '@/shared/types/ultrateam';
import { FLEET_API, fleetRequest, made } from '../api';
import FleetProblemAlert from '../FleetProblemAlert';
import { roleName } from '../fleetText';
import { problemWords } from '../problemWords';
import type { PageParts } from '../page/pageParts';
import SheetButtons from './SheetButtons';
import { MAX_TEAM_MEMBERS, TEAM_ROLES, defaultTeam, teamFormProblems, teamStartRequest, type TeamMemberDraft, type TeamRole } from './teamForm';

const TEAM_TIMEOUT_MS = 3 * 60_000;
const MODELS_TIMEOUT_MS = 40_000;

function useChoicesThere(machineId: string) {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<Partial<UltrateamChoices> & { problem?: FleetProblem }>({});
  useEffect(() => {
    let isCurrent = true;
    void fleetRequest<UltrateamChoices>(FLEET_API.teamModels(machineId), { timeoutMs: MODELS_TIMEOUT_MS }, translate.current).then((result) => {
      if (isCurrent) setRead(result.ok ? result.data : { problem: result.problem });
    });
    return () => { isCurrent = false; };
  }, [machineId, round, translate]);
  return { ...read, again: () => setRound((value) => value + 1) };
}

function TeamForm({ machine, page, onClose }: { machine: FleetMachineView; page: PageParts; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { machineId, name } = machine;
  const isShown = useIsShown();
  const [goal, setGoal] = useState('');
  const [members, setMembers] = useState<TeamMemberDraft[]>(defaultTeam);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [folder, setFolder] = useState('');
  const { models, folders, problem: modelsProblem, again } = useChoicesThere(machineId);
  const isTooOldForFolders = models !== undefined && !folders;
  const key = `${machineId}:team`;
  const isStarting = page.actions.isPending(key);
  const rules = teamFormProblems(members);

  const change = (memberKey: number, patch: Partial<TeamMemberDraft>) => {
    setMembers((now) => now.map((member) => (member.key === memberKey ? { ...member, ...patch } : member)));
  };
  const add = () => setMembers((now) => [...now, { key: Math.max(0, ...now.map((member) => member.key)) + 1, name: '', role: 'builder', model: '' }]);

  const start = async () => {
    setProblem(null);
    const result = await page.actions.run<FleetTeamStartResult>(key, FLEET_API.machineTeams(machineId), {
      method: 'POST', body: teamStartRequest(goal, members, folder), timeoutMs: TEAM_TIMEOUT_MS,
    });
    if (!result.ok || !result.data?.teamId) {
      const failure = result.ok ? made('INTERNAL', t('fleet.problem.unreadable'), { action: t('fleet.problem.tryAgainAction') }) : result.problem;
      if (isShown.current) setProblem(failure);
      else page.say(t('machines.several.reason', { machines: name, reason: problemWords(failure, t, locale).title }));
      return;
    }
    await page.refresh({ fresh: true });
    if (!isShown.current) {
      page.say(t('machines.team.started', { name }));
      return;
    }
    onClose();
    page.open({ kind: 'team', id: result.data.teamId, on: machineId });
  };

  return (
    <Stack component="form" spacing={2} onSubmit={(event) => { event.preventDefault(); void start(); }}>
      <Typography color="textSecondary">{t('fleet.team.intro', { name })}</Typography>
      <Field autoFocus multiline minRows={2} label={t('fleet.team.goal')} placeholder={t('fleet.team.goalExample')} value={goal} onChange={(event) => setGoal(event.target.value)} />
      {isTooOldForFolders ? <Typography color="textSecondary">{t('fleet.team.folderTooOld', { name })}</Typography> : (
        <Field
          select
          label={t('fleet.team.folder', { name })}
          value={folder}
          disabled={!folders}
          help={t('fleet.team.folderHelp')}
          onChange={(event) => setFolder(event.target.value)}
          slotProps={{ select: { displayEmpty: true } }}
        >
          <MenuItem value="">{t('chat.box.noFolder')}</MenuItem>
          {folders?.map(({ path, name: called }) => (
            <MenuItem key={path} value={path}>{called}{folders.some((other) => other.path !== path && other.name === called) && ` · ${path}`}</MenuItem>
          ))}
        </Field>
      )}
      {modelsProblem && <FleetProblemAlert dense severity="warning" problem={modelsProblem} heading={t('fleet.team.modelsUnreadable')} onRetry={again} />}
      <div>
        <Typography component="h3" variant="h3">{t('fleet.team.members')}</Typography>
        <Typography variant="body2" color="textSecondary">{t('fleet.team.membersHelp')}</Typography>
      </div>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {members.map((member, index) => (
          <Box
            component="li"
            key={member.key}
            sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto', gap: 1, alignItems: 'end', py: 1.5, borderTop: 1, borderColor: 'divider' }}
          >
            <Field size="small" label={t('fleet.team.name')} value={member.name} onChange={(event) => change(member.key, { name: event.target.value })} slotProps={{ htmlInput: { 'aria-label': t('fleet.team.nameOf', { number: index + 1 }) } }} />
            <Field select size="small" label={t('fleet.team.role')} value={member.role} onChange={(event) => change(member.key, { role: event.target.value as TeamRole })}>
              {TEAM_ROLES.map((role) => <MenuItem key={role} value={role}>{roleName(role, t)}</MenuItem>)}
            </Field>
            <IconButton
              aria-label={t('fleet.team.removeNamed', { name: member.name.trim() || String(index + 1) })}
              disabled={members.length <= 1}
              onClick={() => setMembers((now) => now.filter((entry) => entry.key !== member.key))}
            >
              <CloseRounded fontSize="small" />
            </IconButton>
            <Box sx={{ gridColumn: '1 / -1' }}>
              <Field select size="small" label={t('fleet.team.model')} value={member.model} onChange={(event) => change(member.key, { model: event.target.value })} slotProps={{ select: { displayEmpty: true } }}>
                <MenuItem value="">{t('fleet.team.usualModel')}</MenuItem>
                {models?.map((model) => <MenuItem key={model.id} value={model.id}>{model.name}</MenuItem>)}
              </Field>
            </Box>
          </Box>
        ))}
      </Box>
      <Box><QuietButton sx={{ ml: -1 }} disabled={members.length >= MAX_TEAM_MEMBERS} onClick={add}>{t('fleet.team.addMember')}</QuietButton></Box>
      {rules.length > 0 && (
        <Box component="ul" role="status" sx={{ m: 0, pl: 2.5, color: 'warning.main' }}>
          {rules.map(({ key: rule, values }) => <Typography component="li" variant="body2" key={`${rule}:${values?.name ?? ''}`}>{t(rule, values)}</Typography>)}
        </Box>
      )}
      {problem && <FleetProblemAlert problem={problem} />}
      <SheetButtons>
        <MainButton type="submit" disabled={isStarting || !goal.trim() || rules.length > 0}>{t(isStarting ? 'fleet.team.starting' : 'fleet.team.start')}</MainButton>
      </SheetButtons>
    </Stack>
  );
}

/** Starts an AI team that works on another machine. */
export default function StartTeamSheet({ isOpen, onClose, ...form }: { isOpen: boolean; machine: FleetMachineView; page: PageParts; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={isOpen} title={t('fleet.team.title', { name: form.machine.name })} onClose={onClose}>
      {isOpen && <TeamForm {...form} onClose={onClose} />}
    </Sheet>
  );
}
