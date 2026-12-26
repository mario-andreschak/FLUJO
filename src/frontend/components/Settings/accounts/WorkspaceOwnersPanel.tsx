'use client';

import { useState } from 'react';
import { Box, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import { type PeopleList, type WorkspaceOwnerRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

/** `user:<id>` or `team:<id>`, so one list can offer people and teams. */
function ownerKey(ownerType: string | null, ownerId: string | null): string {
  return ownerType && ownerId ? `${ownerType}:${ownerId}` : '';
}

export default function WorkspaceOwnersPanel({ people, reload }: { people: PeopleList; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const shownWorkspace = useShownWorkspaceName();
  const nameOf = (workspace: WorkspaceOwnerRow) => shownWorkspace(workspace.shownName ?? workspace.name);
  const personName = (id: string | null) => {
    const person = people.users.find(candidate => candidate.id === id);
    return person ? `${person.displayName} (${person.name})` : t('settings.users.workspaces.goneUser');
  };
  const teamName = (id: string | null) => {
    const team = people.teams.find(candidate => candidate.id === id);
    return team ? t('settings.users.workspaces.team', { name: team.shownName ?? team.name }) : t('settings.users.workspaces.goneTeam');
  };
  const ownerName = (key: string) => key.startsWith('team:') ? teamName(key.slice(5)) : personName(key.slice(5));
  const ownerText = (workspace: WorkspaceOwnerRow) => workspace.ownerType === 'user'
    ? personName(workspace.ownerId)
    : workspace.ownerType === 'team' ? teamName(workspace.ownerId) : t('settings.users.workspaces.unassigned');
  const chosen = (workspace: WorkspaceOwnerRow) => choice[workspace.name]
    ?? (ownerKey(workspace.ownerType, workspace.ownerId) || (people.users[0] ? `user:${people.users[0].id}` : ''));

  const give = async (workspace: WorkspaceOwnerRow) => {
    const key = chosen(workspace);
    if (!key) return;
    const ownerType = key.startsWith('team:') ? 'team' : 'user';
    const result = await send('/api/accounts/users', 'PUT', { workspace: workspace.name, ownerId: key.slice(5), ownerType });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('settings.users.workspaces.moved', { workspace: nameOf(workspace), owner: ownerName(key) }) });
    reload();
  };

  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('settings.users.workspaces.title')}</Typography>
      <Typography variant="body2" color="textSecondary">{t('settings.users.workspaces.intro')}</Typography>
      <TableContainer>
        <Table size="small" aria-label={t('settings.users.workspaces.title')}>
          <TableHead>
            <TableRow>
              <TableCell>{t('settings.users.workspaces.workspace')}</TableCell>
              <TableCell>{t('settings.users.workspaces.owner')}</TableCell>
              <TableCell>{t('settings.users.workspaces.giveColumn')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {people.workspaces.map(workspace => (
              <TableRow key={workspace.name}>
                <TableCell>{nameOf(workspace)}</TableCell>
                <TableCell>{ownerText(workspace)}</TableCell>
                <TableCell>
                  <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <TextField select size="small" label={t('settings.users.workspaces.newOwner', { workspace: nameOf(workspace) })}
                      value={chosen(workspace)} disabled={busy} slotProps={{ select: { native: true } }}
                      onChange={event => setChoice(current => ({ ...current, [workspace.name]: event.target.value }))}>
                      {people.users.map(person => {
                        const shown = `${person.displayName} (${person.name})`;
                        return (
                          <option key={person.id} value={`user:${person.id}`}>
                            {person.disabled ? t('settings.users.workspaces.personTurnedOff', { person: shown }) : shown}
                          </option>
                        );
                      })}
                      {people.teams.map(team => (
                        <option key={team.id} value={`team:${team.id}`}>
                          {t('settings.users.workspaces.team', { name: team.shownName ?? team.name })}
                        </option>
                      ))}
                    </TextField>
                    <QuietButton disabled={busy || !chosen(workspace)}
                      onClick={() => void give(workspace)}>
                      {t('settings.users.workspaces.give')}
                    </QuietButton>
                  </Box>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
