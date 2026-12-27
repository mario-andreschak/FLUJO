'use client';

import { useState, type FormEvent } from 'react';
import { Box, Checkbox, FormControlLabel, MenuItem, Stack } from '@mui/material';
import { Field, MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PASSWORD_MIN_LENGTH, signInNameFrom } from '@/shared/types/accountRules';
import type { InstallationRole } from '@/shared/types/accounts';
import type { TeamName } from './types';
import SignInNameField, { freeSignInName } from './SignInNameField';
import { NoticeAlert, problemAt, useAccountRequest } from './useAccountRequest';

const NO_TEAM = '';

export default function AddPerson({ teams, takenNames, onAdded }: { teams: TeamName[]; takenNames: readonly string[]; onAdded: (said: string) => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [displayName, setDisplayName] = useState('');
  const [typedName, setTypedName] = useState<string>();
  const [password, setPassword] = useState('');
  const [teamId, setTeamId] = useState(NO_TEAM);
  const [role, setRole] = useState<InstallationRole>('member');
  const [hostAccess, setHostAccess] = useState(false);
  const name = typedName ?? freeSignInName(displayName, takenNames);

  const submit = async (event: FormEvent<HTMLElement>) => {
    event.preventDefault();
    if (!name.trim()) return setNotice({ severity: 'error', text: t('problem.SIGN_IN_NAME_UNUSABLE'), field: 'signInName' });
    if (password.length < PASSWORD_MIN_LENGTH) {
      return setNotice({ severity: 'error', text: t('settings.users.passwordTooShort', { min: PASSWORD_MIN_LENGTH }), field: 'password' });
    }
    const result = await send('/api/accounts/users', 'POST', {
      name: name.trim(), displayName: displayName.trim(), password, role,
      hostAccess: role === 'member' && hostAccess,
      ...(teamId === NO_TEAM ? {} : { teamId }),
    });
    if (result?.ok) onAdded(t('people.add.done', { name: displayName.trim(), signIn: signInNameFrom(name) }));
  };

  return (
    <Stack component="form" spacing={2.5} aria-label={t('settings.users.add.title')} onSubmit={event => void submit(event)}>
      <Field autoFocus label={t('people.name')} value={displayName} disabled={busy} autoComplete="off" error={problemAt(notice, 'name')}
        onChange={event => setDisplayName(event.target.value)} />
      <SignInNameField value={name} takenNames={takenNames} error={problemAt(notice, 'signInName')} disabled={busy} onChange={setTypedName} />
      <Field label={t('settings.users.password')} type="password" value={password} disabled={busy} autoComplete="new-password" error={problemAt(notice, 'password')}
        help={t('settings.users.add.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
        onChange={event => setPassword(event.target.value)} />
      {teams.length > 0 && (
        <Field select label={t('people.add.team')} value={teamId} disabled={busy} onChange={event => setTeamId(event.target.value)}>
          <MenuItem value={NO_TEAM}>{t('people.add.noTeam')}</MenuItem>
          {teams.map(team => <MenuItem key={team.id} value={team.id}>{team.shownName ?? team.name}</MenuItem>)}
        </Field>
      )}
      <Field select label={t('settings.users.people.role')} value={role} disabled={busy}
        onChange={event => setRole(event.target.value === 'admin' ? 'admin' : 'member')}>
        <MenuItem value="member">{t('settings.users.people.member')}</MenuItem>
        <MenuItem value="admin">{t('settings.users.people.admin')}</MenuItem>
      </Field>
      {role === 'member' && (
        <FormControlLabel
          control={<Checkbox checked={hostAccess} disabled={busy} onChange={event => setHostAccess(event.target.checked)} />}
          label={t('settings.users.add.hostAccess')}
        />
      )}
      <NoticeAlert notice={notice} />
      <Box><MainButton type="submit" loading={busy} disabled={!displayName.trim()}>{t('settings.users.add.submit')}</MainButton></Box>
    </Stack>
  );
}
