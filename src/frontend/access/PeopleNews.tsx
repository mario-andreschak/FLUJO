"use client";

import { useState, type ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { ButtonRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
import { trashService } from '@/frontend/services/trash';
import { request } from '@/frontend/utils/request';
import type { PeopleNews } from '@/shared/types/peopleNews';
import { useMyRights } from './rights';

const NEWS = '/api/accounts/news';
const TOPICS = ['people'] as const;

/** What waits for the person because of what somebody else did. Nothing where nobody signs in with an own account. */
export function usePeopleNews(hasAccounts: boolean) {
  const { value, readAgain } = useReading<PeopleNews>(hasAccounts ? NEWS : null, undefined, TOPICS);
  const { workspaces, refresh } = useWorkspaces();
  const [joined, setJoined] = useState<{ teamId: string; team: string }>();
  const teamWorkspace = joined && workspaces.find(({ owner }) => owner?.kind === 'team' && owner.id === joined.teamId);
  return {
    news: value,
    count: (value?.invitations.length ?? 0) + (value?.deletedWorkspaces.length ?? 0),
    joined, setJoined, teamWorkspace, readAgain, refresh,
  };
}

export const useMyPeopleNews = () => usePeopleNews(useMyRights() !== undefined);

function Row({ children, answers }: { children: string; answers: (run: (act: () => Promise<unknown>) => void, isBusy: boolean) => ReactNode }) {
  const wordsOf = useRefusalWords();
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const run = async (act: () => Promise<unknown>) => {
    setIsBusy(true);
    setProblem(undefined);
    try { await act(); } catch (failure) { setProblem(wordsOf(failure)); }
    setIsBusy(false);
  };
  return (
    <Box component="li" sx={{ py: 0.5 }}>
      <Typography sx={{ overflowWrap: 'anywhere' }}>{children}</Typography>
      {problem && <Typography role="alert" color="error" variant="body2">{problem}</Typography>}
      <ButtonRow style={{ marginInlineStart: -8 }}>{answers(act => void run(act), isBusy)}</ButtonRow>
    </Box>
  );
}

/** Who invites the person to a team and who deleted a workspace of theirs, each with its answer. */
export function PeopleNewsRows({ news, joined, setJoined, teamWorkspace, readAgain, refresh, onJoined, onOpen }: ReturnType<typeof usePeopleNews> & {
  onJoined?: () => void;
  onOpen?: (workspace: string) => void;
}) {
  const { t, formatDate } = useI18n();
  const answer = async (invitation: { teamId: string; team: string }, value: 'accept' | 'decline') => {
    await request('/api/accounts/teams', 'PATCH', { teamId: invitation.teamId, answer: value });
    if (value === 'accept') {
      setJoined(invitation);
      await refresh();
      onJoined?.();
    }
    await readAgain();
  };
  return (
    <Stack component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
      {joined && (
        <Row answers={(_run, isBusy) => (
          <>
            {teamWorkspace && onOpen && <QuietButton disabled={isBusy} onClick={() => onOpen(teamWorkspace.name)}>{t('settings.users.team.open', { workspace: teamWorkspace.title ?? teamWorkspace.name })}</QuietButton>}
            <QuietButton onClick={() => setJoined(undefined)}>{t('people.news.seen')}</QuietButton>
          </>
        )}>{t('people.news.joined', { team: joined.team })}</Row>
      )}
      {news?.invitations.map(invitation => (
        <Row key={invitation.teamId} answers={(run, isBusy) => (
          <>
            <QuietButton disabled={isBusy} aria-label={t('settings.users.invitation.acceptLabel', { team: invitation.team })} onClick={() => run(() => answer(invitation, 'accept'))}>{t('people.news.yes')}</QuietButton>
            <QuietButton disabled={isBusy} aria-label={t('settings.users.invitation.declineLabel', { team: invitation.team })} onClick={() => run(() => answer(invitation, 'decline'))}>{t('people.news.no')}</QuietButton>
          </>
        )}>
          {invitation.from
            ? t('people.news.invited', { person: invitation.from, team: invitation.team })
            : t('people.news.invitedBySomebody', { team: invitation.team })}
        </Row>
      ))}
      {news?.deletedWorkspaces.map(({ name, title = name, by, keptUntil }) => (
        <Row key={name} answers={(run, isBusy) => (
          <>
            <QuietButton disabled={isBusy} onClick={() => run(async () => {
              await trashService.restore(`workspace~${name}`);
              await Promise.all([refresh(), readAgain()]);
            })}>{t('gone.bringBack')}</QuietButton>
            <QuietButton disabled={isBusy} onClick={() => run(async () => {
              await request(NEWS, 'DELETE', { workspace: name });
              await readAgain();
            })}>{t('people.news.seen')}</QuietButton>
          </>
        )}>
          {t('people.news.deleted', { person: by, name: title, date: formatDate(keptUntil, { dateStyle: 'long' }) })}
        </Row>
      ))}
    </Stack>
  );
}
