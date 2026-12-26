'use client';

import { useState } from 'react';
import AddRounded from '@mui/icons-material/AddRounded';
import { Box, Stack, Typography } from '@mui/material';
import { QuietButton, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TeamRow, TeamsList } from './types';
import TeamCard from './TeamCard';
import { MakeTeam } from './TeamQuestions';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

/**
 * Teams (#575): every signed-in person sees their teams. Team owners and admins change people,
 * roles, names and team workspaces; admins make and delete teams.
 */
export default function TeamsPanel({ teams, me, isAdmin, reload }: { teams: TeamsList; me: string; isAdmin: boolean; reload: () => void }) {
  const { t } = useI18n();
  const { notice, setNotice, send } = useAccountRequest();
  const [isMaking, setIsMaking] = useState(false);
  const [deleted, setDeleted] = useState<TeamRow>();
  const shown = teams.teams.filter(team => team.myState === 'member' || (isAdmin && team.myState === null));
  const bringBack = async ({ name, members, workspaces }: TeamRow) => {
    const result = await send('/api/accounts/teams', 'POST', {
      name, again: { members: members.map(({ userId, role, state }) => ({ userId, role, state })), workspaces },
    });
    if (!result?.ok) return;
    setDeleted(undefined);
    reload();
  };
  return (
    <Stack spacing={3}>
      <Typography variant="body2" color="textSecondary">{t('settings.users.teams.intro')}</Typography>
      {shown.length === 0 && (
        <Typography variant="body2">
          {t(isAdmin ? 'settings.users.teams.none' : 'settings.users.teams.notInTeam')}
        </Typography>
      )}
      {shown.map(team => (
        <TeamCard key={team.id} team={team} me={me} people={teams.people} isAdmin={isAdmin} reload={reload}
          onDeleted={() => { setDeleted(team); reload(); }} />
      ))}
      {isAdmin && <Box><QuietButton startIcon={<AddRounded />} onClick={() => setIsMaking(true)} sx={{ ml: -1 }}>{t('settings.users.makeTeam.title')}</QuietButton></Box>}
      <NoticeAlert notice={notice} />
      {isMaking && (
        <MakeTeam people={teams.people} onClose={() => setIsMaking(false)} onDone={text => {
          setIsMaking(false);
          setNotice({ severity: 'success', text });
          reload();
        }} />
      )}
      <UndoToast
        items={deleted ? [{ id: deleted.id, message: t('settings.users.team.deleted', { team: deleted.name }), onUndo: () => void bringBack(deleted) }] : []}
        onDismiss={() => setDeleted(undefined)}
      />
    </Stack>
  );
}
