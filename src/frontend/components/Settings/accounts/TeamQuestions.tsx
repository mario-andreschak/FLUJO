'use client';

import { useState } from 'react';
import { FormControlLabel, MenuItem, Radio, RadioGroup, Stack, Typography } from '@mui/material';
import { Field, PickField, Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import { TEAM_ROLES, type TeamRole } from '@/shared/types/accountRules';
import { createdFolder, isTeamRole } from './accountsApi';
import { TEAM_ROLE_WORDS, type TeamCandidate, type TeamRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

const TEAMS = '/api/accounts/teams';

interface TeamQuestionProps {
  team: TeamRow;
  onDone: (said: string) => void;
  onClose: () => void;
}

export function AddToTeam({ team, candidates, onDone, onClose }: TeamQuestionProps & { candidates: TeamCandidate[] }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [personId, setPersonId] = useState<string>();
  const [role, setRole] = useState<TeamRole>('member');
  const [isInvited, setIsInvited] = useState(false);
  const add = async () => {
    const result = await send(TEAMS, 'PATCH', { teamId: team.id, member: { userId: personId, role, ...(isInvited ? { invite: true } : {}) } });
    const name = candidates.find(({ id }) => id === personId)?.displayName ?? '';
    if (result?.ok) onDone(isInvited ? t('settings.users.team.invitedDone', { name }) : t('settings.users.team.addedDone', { name, team: team.name }));
  };
  return (
    <Question
      open
      title={t('people.team.add.title', { team: team.name })}
      actionLabel={t('settings.users.team.addSubmit')}
      safeLabel={t('common.cancel')}
      isActionOff={!personId}
      isUnderWay={busy}
      onAction={() => void add()}
      onClose={onClose}
    >
      <Stack spacing={2}>
        <PickField label={t('people.team.add.who')} value={personId} onPick={setPersonId}
          options={candidates.map(({ id, displayName, name }) => ({ id, name: displayName, about: name }))} />
        <Field select label={t('settings.users.people.role')} value={role}
          onChange={event => { if (isTeamRole(event.target.value)) setRole(event.target.value); }}>
          {TEAM_ROLES.map(each => <MenuItem key={each} value={each}>{t(TEAM_ROLE_WORDS[each].label)}</MenuItem>)}
        </Field>
        <RadioGroup aria-label={t('settings.users.team.howToAdd', { team: team.name })} value={String(isInvited)} onChange={(_event, value) => setIsInvited(value === 'true')}>
          <FormControlLabel value="false" control={<Radio />} label={t('settings.users.team.addNow')} />
          <FormControlLabel value="true" control={<Radio />} label={t('settings.users.team.invite')} />
        </RadioGroup>
        <NoticeAlert notice={notice} />
      </Stack>
    </Question>
  );
}

export function RenameTeam({ team, onDone, onClose }: TeamQuestionProps) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [name, setName] = useState(team.name);
  const save = async () => {
    const result = await send(TEAMS, 'PATCH', { teamId: team.id, name: name.trim() });
    if (result?.ok) onDone(t('settings.users.team.renamed', { name: name.trim() }));
  };
  return (
    <Question
      open
      title={t('people.rename.title', { name: team.name })}
      actionLabel={t('common.save')}
      safeLabel={t('common.cancel')}
      isActionOff={!name.trim()}
      isUnderWay={busy}
      onAction={() => void save()}
      onClose={onClose}
    >
      <Field autoFocus label={t('settings.users.makeTeam.name')} value={name} onChange={event => setName(event.target.value)} />
      <NoticeAlert notice={notice} />
    </Question>
  );
}

export function MakeTeamWorkspace({ team, onMade, onClose }: Omit<TeamQuestionProps, 'onDone'> & { onMade: (workspace: { folder: string; title: string }) => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [name, setName] = useState('');
  const title = name.trim();
  const make = async () => {
    const result = await send('/api/workspaces', 'POST', { name: title, teamId: team.id });
    if (result?.ok) onMade({ folder: createdFolder(result) ?? title, title });
  };
  return (
    <Question
      open
      title={t('people.team.newWorkspace.title', { team: team.name })}
      actionLabel={t('common.create')}
      safeLabel={t('common.cancel')}
      isActionOff={!title}
      isUnderWay={busy}
      onAction={() => void make()}
      onClose={onClose}
    >
      <Field autoFocus label={t('people.name')} help={t('settings.users.team.workspaceHelp')} value={name} onChange={event => setName(event.target.value)} />
      <NoticeAlert notice={notice} />
    </Question>
  );
}

export function DeleteTeam({ team, me, people, onDeleted, onClose }: Omit<TeamQuestionProps, 'onDone'> & {
  me: string;
  people: TeamCandidate[];
  onDeleted: () => void;
}) {
  const { t, tp, formatList } = useI18n();
  const shownWorkspace = useShownWorkspaceName();
  const { busy, notice, send } = useAccountRequest();
  const [heir, setHeir] = useState(me);
  const names = formatList((team.shownWorkspaces ?? team.workspaces).map(shownWorkspace));
  const remove = async () => {
    const result = await send(TEAMS, 'DELETE', { teamId: team.id, workspacesTo: heir });
    if (result?.ok) onDeleted();
  };
  return (
    <Question
      open
      title={t('settings.users.team.deleteLabel', { team: team.name })}
      description={t('people.team.delete.body')}
      actionLabel={t('settings.users.team.delete')}
      safeLabel={t('common.cancel')}
      isUnderWay={busy}
      onAction={() => void remove()}
      onClose={onClose}
    >
      {team.workspaces.length > 0 && (
        <Stack spacing={2} sx={{ mt: 2 }}>
          <Typography sx={{ overflowWrap: 'anywhere' }}>{tp('people.team.delete.workspaces', team.workspaces.length, { names })}</Typography>
          <Field select label={t('people.team.delete.heir')} value={heir} onChange={event => setHeir(event.target.value)}>
            {people.map(({ id, displayName: name }) => <MenuItem key={id} value={id}>{id === me ? t('settings.users.people.you', { name }) : name}</MenuItem>)}
          </Field>
        </Stack>
      )}
      <NoticeAlert notice={notice} />
    </Question>
  );
}

export function MakeTeam({ people, onDone, onClose }: Omit<TeamQuestionProps, 'team'> & { people: TeamCandidate[] }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [name, setName] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const make = async () => {
    const result = await send(TEAMS, 'POST', { name: name.trim(), ...(ownerId ? { ownerUserId: ownerId } : {}) });
    if (result?.ok) onDone(t('settings.users.makeTeam.made', { team: name.trim() }));
  };
  return (
    <Question
      open
      title={t('settings.users.makeTeam.title')}
      actionLabel={t('settings.users.makeTeam.submit')}
      safeLabel={t('common.cancel')}
      isActionOff={!name.trim()}
      isUnderWay={busy}
      onAction={() => void make()}
      onClose={onClose}
    >
      <Stack spacing={2}>
        <Field autoFocus label={t('settings.users.makeTeam.name')} value={name} onChange={event => setName(event.target.value)} />
        <Field select label={t('settings.users.makeTeam.firstOwner')} help={t('settings.users.makeTeam.firstOwnerHelp')} value={ownerId}
          onChange={event => setOwnerId(event.target.value)}>
          <MenuItem value="">{t('settings.users.makeTeam.nobody')}</MenuItem>
          {people.map(person => <MenuItem key={person.id} value={person.id}>{person.displayName}</MenuItem>)}
        </Field>
        <NoticeAlert notice={notice} />
      </Stack>
    </Question>
  );
}
