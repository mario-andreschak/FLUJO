'use client';

import { Box, Stack } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import { ButtonRow, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { TEAM_ROLE_WORDS, type TeamRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

/** One invitation the signed-in person has not answered yet. */
function Invitation({ team, isOnly, reload }: { team: TeamRow; isOnly: boolean; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const Accept = isOnly ? MainButton : QuietButton;
  const answer = async (value: 'accept' | 'decline') => {
    const result = await send('/api/accounts/teams', 'PATCH', { teamId: team.id, answer: value });
    if (result?.ok) reload();
  };
  return (
    <Stack spacing={1}>
      <Box><Trans message={TEAM_ROLE_WORDS[team.myRole ?? 'member'].invited} values={{ team: <strong>{team.name}</strong> }} /></Box>
      <ButtonRow>
        <Accept loading={busy} aria-label={t('settings.users.invitation.acceptLabel', { team: team.name })} onClick={() => void answer('accept')}>
          {t('settings.users.invitation.accept')}
        </Accept>
        <QuietButton disabled={busy} aria-label={t('settings.users.invitation.declineLabel', { team: team.name })} onClick={() => void answer('decline')}>
          {t('settings.users.invitation.decline')}
        </QuietButton>
      </ButtonRow>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

export default function Invitations({ teams, reload }: { teams: readonly TeamRow[]; reload: () => void }) {
  const invited = teams.filter(team => team.myState === 'invited');
  return invited.map(team => <Invitation key={team.id} team={team} isOnly={invited.length === 1} reload={reload} />);
}
