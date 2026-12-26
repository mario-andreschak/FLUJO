'use client';

import { useState, type FormEvent } from 'react';
import { Box, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { Question, QuietButton, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import { TEAM_ROLES, type TeamRole } from '@/shared/types/accountRules';
import { createdFolder, isTeamRole } from './accountsApi';
import { TEAM_ROLE_WORDS, type ApiResult, type Notice, type TeamCandidate, type TeamMemberRow, type TeamRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';
import WaitingAutomations from './WaitingAutomations';

function RoleOptions() {
  const { t } = useI18n();
  return (
    <>
      {TEAM_ROLES.map(role => <option key={role} value={role}>{t(TEAM_ROLE_WORDS[role].label)}</option>)}
    </>
  );
}

function openWorkspace(name: string) {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- switching workspaces needs a full page load, like the workspace tabs do
  window.location.assign(`/?workspace=${encodeURIComponent(name)}`);
}

interface TeamCardProps {
  team: TeamRow;
  people: TeamCandidate[];
  isAdmin: boolean;
  reload: () => void;
  announce: (notice: Notice) => void;
}

/** One team: its members, its workspaces and, for its owners and admins, the controls to change it. */
export default function TeamCard({ team, people, isAdmin, reload, announce }: TeamCardProps) {
  const { t, formatList } = useI18n();
  const shownWorkspace = useShownWorkspaceName();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [personId, setPersonId] = useState('');
  const [role, setRole] = useState<TeamRole>('member');
  const [how, setHow] = useState<'add' | 'invite'>('add');
  const [newName, setNewName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [madeWorkspace, setMadeWorkspace] = useState<{ folder: string; title: string } | null>(null);
  const [removed, setRemoved] = useState<TeamMemberRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const candidates = people.filter(person => !team.members.some(member => member.userId === person.id));
  const chosenPerson = candidates.some(person => person.id === personId) ? personId : candidates[0]?.id ?? '';

  /** Send one change; on success show `done` and load the teams again. */
  const run = async (url: string, method: string, body: unknown, done: string | null): Promise<ApiResult | null> => {
    const result = await send(url, method, body);
    if (result?.code === 'ACCOUNTS_CHANGED') {
      setNotice({ severity: 'error', text: t('settings.users.team.changed') });
      reload();
      return null;
    }
    if (!result?.ok) return null;
    if (done) setNotice({ severity: 'success', text: done });
    reload();
    return result;
  };
  const changeMember = (userId: string, change: Record<string, unknown>, done: string | null) =>
    run('/api/accounts/teams', 'PATCH', { teamId: team.id, member: { userId, ...change } }, done);

  const remove = async (member: TeamMemberRow) => {
    if (await changeMember(member.userId, { remove: true }, null)) setRemoved(member);
  };
  const bringBack = async ({ userId, role: earlier, state, displayName }: TeamMemberRow) => {
    const isBack = await changeMember(userId, { role: earlier, ...(state === 'invited' ? { invite: true } : {}) },
      t('settings.users.team.addedDone', { name: displayName, team: team.name }));
    if (isBack) setRemoved(null);
  };
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const person = candidates.find(candidate => candidate.id === chosenPerson);
    if (!person) return;
    const invite = how === 'invite';
    if (await changeMember(person.id, { role, ...(invite ? { invite: true } : {}) },
      invite
        ? t('settings.users.team.invitedDone', { name: person.displayName })
        : t('settings.users.team.addedDone', { name: person.displayName, team: team.name }))) {
      setPersonId('');
      setRole('member');
      setHow('add');
    }
  };
  const rename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newName.trim()) return;
    if (await run('/api/accounts/teams', 'PATCH', { teamId: team.id, name: newName.trim() },
      t('settings.users.team.renamed', { name: newName.trim() }))) {
      setNewName('');
    }
  };
  const makeWorkspace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = workspaceName.trim();
    if (!name) return;
    const made = await run('/api/workspaces', 'POST', { name, teamId: team.id },
      t('settings.users.team.workspaceMade', { workspace: name, team: team.name }));
    if (made) {
      setWorkspaceName('');
      setMadeWorkspace({ folder: createdFolder(made) ?? name, title: name });
    }
  };
  const deleteTeam = async () => {
    const result = await send('/api/accounts/teams', 'DELETE', { teamId: team.id });
    if (!result?.ok) return;
    announce({ severity: 'success', text: t('settings.users.team.deleted', { team: team.name }) });
    reload();
  };

  return (
    <Box component="section" aria-label={t('settings.users.team.region', { team: team.name })}
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
      <Stack spacing={1.5}>
        <Typography variant="h4" component="h4">{team.name}</Typography>
        <Typography variant="body2">
          {team.myRole ? t(TEAM_ROLE_WORDS[team.myRole].yours) : t('settings.users.team.notMember')}
        </Typography>
        <Typography variant="body2">
          {team.workspaces.length > 0
            ? t('settings.users.team.workspaces', { list: formatList((team.shownWorkspaces ?? team.workspaces).map(shownWorkspace)) })
            : t('settings.users.team.noWorkspace')}
        </Typography>
        <TableContainer>
          <Table size="small" aria-label={t('settings.users.team.members', { team: team.name })}>
            <TableHead>
              <TableRow>
                <TableCell>{t('settings.users.people.name')}</TableCell>
                <TableCell>{t('settings.users.people.role')}</TableCell>
                <TableCell>{t('settings.users.people.status')}</TableCell>
                {team.mayManage && <TableCell>{t('settings.users.people.actions')}</TableCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {team.members.length === 0 && (
                <TableRow>
                  <TableCell colSpan={team.mayManage ? 4 : 3}>{t('settings.users.team.empty')}</TableCell>
                </TableRow>
              )}
              {team.members.map(member => (
                <TableRow key={member.userId}>
                  <TableCell>{member.displayName} ({member.name})</TableCell>
                  <TableCell>
                    {team.mayManage
                      ? (
                        <TextField select size="small" value={member.role} disabled={busy} sx={{ minWidth: 140 }}
                          slotProps={{ select: { native: true }, htmlInput: { 'aria-label': t('settings.users.team.roleOf', { name: member.name, team: team.name }) } }}
                          onChange={event => {
                            const next = event.target.value;
                            if (isTeamRole(next) && next !== member.role) {
                              void changeMember(member.userId, { role: next },
                                t(TEAM_ROLE_WORDS[next].now, { name: member.displayName, team: team.name }));
                            }
                          }}>
                          <RoleOptions />
                        </TextField>
                      )
                      : t(TEAM_ROLE_WORDS[member.role].label)}
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{t(member.state === 'invited' ? 'settings.users.team.invited' : 'settings.users.team.inTeam')}</TableCell>
                  {team.mayManage && (
                    <TableCell>
                      <QuietButton disabled={busy}
                        aria-label={t('settings.users.team.removeLabel', { name: member.name, team: team.name })}
                        onClick={() => void remove(member)}>
                        {t('settings.users.team.remove')}
                      </QuietButton>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {team.mayManage && (
          <>
            {candidates.length > 0
              ? (
                <Box component="form" onSubmit={add} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <TextField select size="small" label={t('settings.users.team.personToAdd', { team: team.name })}
                    value={chosenPerson} disabled={busy}
                    slotProps={{ select: { native: true } }} onChange={event => setPersonId(event.target.value)}>
                    {candidates.map(person => (
                      <option key={person.id} value={person.id}>{person.displayName} ({person.name})</option>
                    ))}
                  </TextField>
                  <TextField select size="small" label={t('settings.users.team.roleIn', { team: team.name })} value={role}
                    disabled={busy} slotProps={{ select: { native: true } }}
                    onChange={event => { if (isTeamRole(event.target.value)) setRole(event.target.value); }}>
                    <RoleOptions />
                  </TextField>
                  <TextField select size="small" label={t('settings.users.team.howToAdd', { team: team.name })} value={how}
                    disabled={busy} slotProps={{ select: { native: true } }}
                    onChange={event => setHow(event.target.value === 'invite' ? 'invite' : 'add')}>
                    <option value="add">{t('settings.users.team.addNow')}</option>
                    <option value="invite">{t('settings.users.team.invite')}</option>
                  </TextField>
                  <QuietButton type="submit" disabled={busy || !chosenPerson}>{t('settings.users.team.addSubmit')}</QuietButton>
                </Box>
              )
              : <Typography variant="body2">{t('settings.users.team.everyoneIn')}</Typography>}
            <Box component="form" onSubmit={makeWorkspace} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <TextField size="small" label={t('settings.users.team.newWorkspace', { team: team.name })} value={workspaceName}
                disabled={busy} helperText={t('settings.users.team.workspaceHelp')}
                onChange={event => setWorkspaceName(event.target.value)} />
              <QuietButton type="submit" disabled={busy || !workspaceName.trim()}>
                {t('settings.users.team.makeWorkspace')}
              </QuietButton>
            </Box>
            {madeWorkspace && (
              <Box>
                <QuietButton onClick={() => openWorkspace(madeWorkspace.folder)}>
                  {t('settings.users.team.open', { workspace: madeWorkspace.title })}
                </QuietButton>
              </Box>
            )}
            <Box component="form" onSubmit={rename} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <TextField size="small" label={t('settings.users.team.newName', { team: team.name })} value={newName} disabled={busy}
                onChange={event => setNewName(event.target.value)} />
              <QuietButton type="submit" disabled={busy || !newName.trim()}>{t('settings.users.team.rename')}</QuietButton>
            </Box>
          </>
        )}
        {isAdmin && (
          <Box>
            <QuietButton disabled={busy} aria-label={t('settings.users.team.deleteLabel', { team: team.name })} onClick={() => setDeleting(true)}>
              {t('settings.users.team.delete')}
            </QuietButton>
            <Question
              open={deleting}
              title={t('settings.users.team.deleteLabel', { team: team.name })}
              description={t('settings.users.team.deleteConfirm', { team: team.name })}
              actionLabel={t('settings.users.team.yesDelete')}
              safeLabel={t('settings.users.cancel')}
              onAction={() => { setDeleting(false); void deleteTeam(); }}
              onClose={() => setDeleting(false)}
            />
          </Box>
        )}
        {removed && <WaitingAutomations person={{ id: removed.userId, name: removed.displayName }} />}
        <UndoToast
          items={removed ? [{
            id: removed.userId,
            message: t('settings.users.team.removed', { name: removed.displayName, team: team.name }),
            onUndo: () => void bringBack(removed),
          }] : []}
          onDismiss={() => setRemoved(null)}
        />
        <NoticeAlert notice={notice} />
      </Stack>
    </Box>
  );
}
