'use client';

import { Box, Stack } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import { ButtonRow, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { TEAM_ROLE_WORDS, type TeamRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

/** One invitation the signed-in person has not answered yet. */
function Invitation({ team, reload }: { team: TeamRow; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const answer = async (value: 'accept' | 'decline') => {
    const result = await send('/api/accounts/teams', 'PATCH', { teamId: team.id, answer: value });
    if (result?.ok) reload();
  };
  return (
    <Stack spacing={1}>
      <Box><Trans message={TEAM_ROLE_WORDS[team.myRole ?? 'member'].invited} values={{ team: <strong>{team.name}</strong> }} /></Box>
      <ButtonRow>
        <MainButton loading={busy} aria-label={t('settings.users.invitation.acceptLabel', { team: team.name })} onClick={() => void answer('accept')}>
          {t('settings.users.invitation.accept')}
        </MainButton>
        <QuietButton disabled={busy} aria-label={t('settings.users.invitation.declineLabel', { team: team.name })} onClick={() => void answer('decline')}>
          {t('settings.users.invitation.decline')}
        </QuietButton>
      </ButtonRow>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

export default function Invitations({ teams, reload }: { teams: readonly TeamRow[]; reload: () => void }) {
  return teams.filter(team => team.myState === 'invited').map(team => <Invitation key={team.id} team={team} reload={reload} />);
}
