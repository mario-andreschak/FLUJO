'use client';

import { useState, type FormEvent } from 'react';
import { Alert, Box, Stack, TextField, Typography } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { TEAM_ROLE_WORDS, type Notice, type TeamCandidate, type TeamRow, type TeamsList } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';
import TeamCard from './TeamCard';

/** One invitation the signed-in person has not answered yet. */
function InvitationNotice({ team, reload }: { team: TeamRow; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const answer = async (value: 'accept' | 'decline') => {
    const result = await send('/api/accounts/teams', 'PATCH', { teamId: team.id, answer: value });
    if (result?.ok) reload();
  };
  const role = team.myRole ?? 'member';
  return (
    <Stack spacing={1}>
      <Alert severity="info">
        <Stack spacing={1}>
          <span>
            <Trans message={TEAM_ROLE_WORDS[role].invited} values={{ team: <strong>{team.name}</strong> }} />
          </span>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <QuietButton disabled={busy}
              aria-label={t('settings.users.invitation.acceptLabel', { team: team.name })}
              onClick={() => void answer('accept')}>
              {t('settings.users.invitation.accept')}
            </QuietButton>
            <QuietButton disabled={busy}
              aria-label={t('settings.users.invitation.declineLabel', { team: team.name })}
              onClick={() => void answer('decline')}>
              {t('settings.users.invitation.decline')}
            </QuietButton>
          </Box>
        </Stack>
      </Alert>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

/** Admins make teams; the first owner is optional because an admin can manage any team. */
function MakeTeamForm({ people, reload }: { people: TeamCandidate[]; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [name, setName] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const teamName = name.trim();
    if (!teamName) {
      setNotice({ severity: 'error', text: t('settings.users.makeTeam.nameRequired') });
      return;
    }
    const result = await send('/api/accounts/teams', 'POST', { name: teamName, ...(ownerId ? { ownerUserId: ownerId } : {}) });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('settings.users.makeTeam.made', { team: teamName }) });
    setName('');
    setOwnerId('');
    reload();
  };
  return (
    <Stack spacing={1.5}>
      <Typography variant="h4" component="h4">{t('settings.users.makeTeam.title')}</Typography>
      <Box component="form" onSubmit={submit} sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 480 }}>
        <TextField label={t('settings.users.makeTeam.name')} value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        <TextField select label={t('settings.users.makeTeam.firstOwner')} value={ownerId} disabled={busy}
          helperText={t('settings.users.makeTeam.firstOwnerHelp')}
          slotProps={{ select: { native: true }, inputLabel: { shrink: true } }} onChange={event => setOwnerId(event.target.value)}>
          <option value="">{t('settings.users.makeTeam.nobody')}</option>
          {people.map(person => <option key={person.id} value={person.id}>{person.displayName} ({person.name})</option>)}
        </TextField>
        <Box>
          <QuietButton type="submit" disabled={busy}>{t('settings.users.makeTeam.submit')}</QuietButton>
        </Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

/**
 * Teams (#575): every signed-in person sees their teams and invitations. Team
 * owners and admins change members, roles, names and team workspaces; admins
 * make and delete teams.
 */
export default function TeamsPanel({ teams, isAdmin, reload }: { teams: TeamsList; isAdmin: boolean; reload: () => void }) {
  const { t } = useI18n();
  const [notice, setNotice] = useState<Notice | null>(null);
  const invitations = teams.teams.filter(team => team.myState === 'invited');
  const shown = teams.teams.filter(team => team.myState === 'member' || (isAdmin && team.myState === null));
  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('settings.users.teams.title')}</Typography>
      <Typography variant="body2" color="textSecondary">{t('settings.users.teams.intro')}</Typography>
      {invitations.map(team => <InvitationNotice key={team.id} team={team} reload={reload} />)}
      {shown.length === 0 && (
        <Typography variant="body2">
          {t(isAdmin ? 'settings.users.teams.none' : 'settings.users.teams.notInTeam')}
        </Typography>
      )}
      {shown.map(team => (
        <TeamCard key={team.id} team={team} people={teams.people} isAdmin={isAdmin} reload={reload} announce={setNotice} />
      ))}
      <NoticeAlert notice={notice} />
      {isAdmin && <MakeTeamForm people={teams.people} reload={reload} />}
    </Stack>
  );
}
