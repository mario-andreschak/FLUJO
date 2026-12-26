'use client';

import { useState, type FormEvent } from 'react';
import { Alert, Box, Checkbox, FormControlLabel, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PASSWORD_MIN_LENGTH } from '@/shared/types/accountRules';
import type { InstallationRole } from '@/shared/types/accounts';
import { type PeopleList, type Person } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';
import WaitingAutomations from './WaitingAutomations';

export function PeoplePanel({ people, reload }: { people: PeopleList; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [passwordFor, setPasswordFor] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const change = async (person: Person, patch: Record<string, unknown>, done: string) => {
    const result = await send('/api/accounts/users', 'PATCH', { id: person.id, ...patch, expectedRevision: people.revision });
    if (result?.code === 'ACCOUNTS_CHANGED') {
      setNotice({ severity: 'error', text: t('settings.users.people.changed') });
      reload();
      return false;
    }
    if (!result?.ok) return false;
    setNotice({ severity: 'success', text: done });
    reload();
    return true;
  };
  const savePassword = async (event: FormEvent<HTMLFormElement>, person: Person) => {
    event.preventDefault();
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setNotice({ severity: 'error', text: t('settings.users.passwordTooShort', { min: PASSWORD_MIN_LENGTH }) });
      return;
    }
    if (await change(person, { password: newPassword }, t('settings.users.people.passwordSaved', { name: person.displayName }))) {
      setPasswordFor(null);
      setNewPassword('');
    }
  };

  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('settings.users.people.title')}</Typography>
      <Alert severity="warning">{t('settings.users.people.hostAccessWarning')}</Alert>
      <TableContainer>
        <Table size="small" aria-label={t('settings.users.people.title')}>
          <TableHead>
            <TableRow>
              <TableCell>{t('settings.users.people.name')}</TableCell>
              <TableCell>{t('settings.users.displayName')}</TableCell>
              <TableCell>{t('settings.users.people.role')}</TableCell>
              <TableCell>{t('settings.users.people.hostAccess')}</TableCell>
              <TableCell>{t('settings.users.people.status')}</TableCell>
              <TableCell>{t('settings.users.people.actions')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {people.users.map(person => (
              <TableRow key={person.id}>
                <TableCell>{person.id === people.me ? t('settings.users.people.you', { name: person.name }) : person.name}</TableCell>
                <TableCell>{person.displayName}</TableCell>
                <TableCell>{t(person.role === 'admin' ? 'settings.users.people.admin' : 'settings.users.people.member')}</TableCell>
                <TableCell>{t(person.hostAccess ? 'settings.users.people.yes' : 'settings.users.people.no')}</TableCell>
                <TableCell>{t(person.disabled ? 'settings.users.people.statusOff' : 'settings.users.people.statusActive')}</TableCell>
                <TableCell>
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <QuietButton disabled={busy} onClick={() => void change(person, { disabled: !person.disabled },
                      t(person.disabled ? 'settings.users.people.turnedOn' : 'settings.users.people.turnedOff', { name: person.displayName }))}>
                      {t(person.disabled ? 'settings.users.people.turnOn' : 'settings.users.people.turnOff')}
                    </QuietButton>
                    <QuietButton disabled={busy} onClick={() => void change(person,
                      { role: person.role === 'admin' ? 'member' : 'admin' },
                      t(person.role === 'admin' ? 'settings.users.people.nowMember' : 'settings.users.people.nowAdmin', { name: person.displayName }))}>
                      {t(person.role === 'admin' ? 'settings.users.people.makeMember' : 'settings.users.people.makeAdmin')}
                    </QuietButton>
                    {person.role === 'member' && (
                      <QuietButton disabled={busy}
                        onClick={() => void change(person, { hostAccess: !person.hostAccess },
                          t(person.hostAccess ? 'settings.users.people.hostAccessRemoved' : 'settings.users.people.hostAccessAllowed',
                            { name: person.displayName }))}>
                        {t(person.hostAccess ? 'settings.users.people.removeHostAccess' : 'settings.users.people.allowHostAccess')}
                      </QuietButton>
                    )}
                    <QuietButton disabled={busy} onClick={() => { setPasswordFor(person.id); setNewPassword(''); }}>
                      {t('settings.users.people.setPassword')}
                    </QuietButton>
                  </Box>
                  {passwordFor === person.id && (
                    <Box component="form" onSubmit={event => void savePassword(event, person)}
                      sx={{ display: 'flex', gap: 1, mt: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                      <TextField label={t('settings.users.people.newPasswordFor', { name: person.name })} type="password" size="small"
                        autoComplete="new-password" value={newPassword} disabled={busy}
                        helperText={t('settings.users.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
                        onChange={event => setNewPassword(event.target.value)} />
                      <QuietButton type="submit" disabled={busy}>
                        {t('settings.users.people.savePassword')}
                      </QuietButton>
                      <QuietButton disabled={busy} onClick={() => { setPasswordFor(null); setNewPassword(''); }}>
                        {t('settings.users.cancel')}
                      </QuietButton>
                    </Box>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <NoticeAlert notice={notice} />
      {people.users.filter(({ disabled }) => disabled).map(({ id, displayName }) => <WaitingAutomations key={id} person={{ id, name: displayName }} />)}
    </Stack>
  );
}

export function AddPersonForm({ reload }: { reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<InstallationRole>('member');
  const [hostAccess, setHostAccess] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password.length < PASSWORD_MIN_LENGTH) {
      setNotice({ severity: 'error', text: t('settings.users.passwordTooShort', { min: PASSWORD_MIN_LENGTH }) });
      return;
    }
    const result = await send('/api/accounts/users', 'POST', {
      name: name.trim(),
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      password,
      role,
      hostAccess: role === 'member' && hostAccess,
    });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('settings.users.add.added', { name: name.trim() }) });
    setName(''); setDisplayName(''); setPassword(''); setRole('member'); setHostAccess(false);
    reload();
  };

  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('settings.users.add.title')}</Typography>
      <Box component="form" aria-label={t('settings.users.add.title')} onSubmit={submit}
        sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 480 }}>
        <TextField label={t('settings.users.add.name')} value={name} disabled={busy} autoComplete="off"
          helperText={t('settings.users.nameHelp')}
          onChange={event => setName(event.target.value)} />
        <TextField label={t('settings.users.displayName')} value={displayName} disabled={busy}
          helperText={t('settings.users.add.displayNameHelp')}
          onChange={event => setDisplayName(event.target.value)} />
        <TextField label={t('settings.users.password')} type="password" value={password} disabled={busy} autoComplete="new-password"
          helperText={t('settings.users.add.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
          onChange={event => setPassword(event.target.value)} />
        <TextField select label={t('settings.users.people.role')} value={role} disabled={busy} slotProps={{ select: { native: true } }}
          onChange={event => setRole(event.target.value === 'admin' ? 'admin' : 'member')}>
          <option value="member">{t('settings.users.people.member')}</option>
          <option value="admin">{t('settings.users.people.admin')}</option>
        </TextField>
        {role === 'member' && (
          <FormControlLabel
            control={<Checkbox checked={hostAccess} disabled={busy} onChange={event => setHostAccess(event.target.checked)} />}
            label={t('settings.users.add.hostAccess')}
          />
        )}
        <Box>
          <QuietButton type="submit" disabled={busy}>{t('settings.users.add.submit')}</QuietButton>
        </Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
