'use client';

import { Box, MenuItem, Stack, Typography } from '@mui/material';
import { Field, LongList } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import type { PeopleList, WorkspaceOwnerRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

const NOBODY = '';

/** `user:<id>` or `team:<id>`, so one list can offer people and teams. */
const ownerKey = ({ ownerType, ownerId }: WorkspaceOwnerRow) => (ownerType && ownerId ? `${ownerType}:${ownerId}` : NOBODY);

export default function WorkspaceOwnersPanel({ people, reload }: { people: PeopleList; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const shownWorkspace = useShownWorkspaceName();
  const owners = [
    ...people.users.map(({ id, displayName: person, disabled }) => ({ key: `user:${id}`, name: disabled ? t('settings.users.workspaces.personTurnedOff', { person }) : person })),
    ...people.teams.map(({ id, name, shownName }) => ({ key: `team:${id}`, name: t('settings.users.workspaces.team', { name: shownName ?? name }) })),
  ];

  const give = async (workspace: WorkspaceOwnerRow, shownName: string, key: string) => {
    const [ownerType, ownerId] = key.split(':');
    const result = await send('/api/accounts/users', 'PUT', { workspace: workspace.name, ownerId, ownerType });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('settings.users.workspaces.moved', { workspace: shownName, owner: owners.find(owner => owner.key === key)?.name ?? '' }) });
    reload();
  };

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="textSecondary">{t('settings.users.workspaces.intro')}</Typography>
      <Box sx={{ maxWidth: 480 }}>
        <LongList items={people.workspaces} itemKey={({ name }) => name} label={t('settings.users.workspaces.title')}>
        {workspace => {
          const name = shownWorkspace(workspace.shownName ?? workspace.name);
          const owner = ownerKey(workspace);
          const isKnown = owners.some(({ key }) => key === owner);
          return (
            <Box sx={{ py: 1 }}>
              <Field select label={t('people.workspaces.belongsTo', { workspace: name })} value={owner} disabled={busy}
                onChange={event => void give(workspace, name, event.target.value)}>
                {!isKnown && (
                  <MenuItem value={owner} disabled>
                    {t(owner === NOBODY ? 'settings.users.workspaces.unassigned'
                      : workspace.ownerType === 'team' ? 'settings.users.workspaces.goneTeam' : 'settings.users.workspaces.goneUser')}
                  </MenuItem>
                )}
                {owners.map(({ key, name: shown }) => <MenuItem key={key} value={key}>{shown}</MenuItem>)}
              </Field>
            </Box>
          );
        }}
      </LongList>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
