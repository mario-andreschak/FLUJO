'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Box, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { UltrateamView } from '@/shared/types/ultrateam';

const WORKING_REFRESH_MS = 5_000;

/**
 * Chat teams (#1706 step 5) in the Waves "FACTORY" view: every Ultrateam of
 * this workspace with its members, what each is doing and how far the board is,
 * read from the teams' own FACTORY boards. Live while a team works.
 */
export default function ChatTeamsPanel() {
  const { t } = useI18n();
  const [teams, setTeams] = useState<UltrateamView[] | null>(null);
  const [localOnly, setLocalOnly] = useState(false);
  const load = useCallback(() => Promise.resolve().then(() => fetch('/api/ultrateam', { cache: 'no-store' }))
    .then(async (response) => {
      if (response?.status === 403) { setLocalOnly(true); return; }
      if (response?.ok) {
        setLocalOnly(false);
        setTeams(((await response.json()) as { teams: UltrateamView[] }).teams);
      }
    })
    .catch(() => undefined), []);
  useEffect(() => { void load(); }, [load]);
  const working = Boolean(teams?.some((team) => team.status === 'working'));
  useInterval(() => { if (document.visibilityState === 'visible') void load(); }, localOnly ? null : (working ? WORKING_REFRESH_MS : 30_000));

  return (
    <Box data-testid="factory-chat-teams" sx={{ mb: 2 }}>
      <Typography variant="h6" sx={{ mb: 1 }}>{t('ultrateam.waves.title')}</Typography>
      {localOnly && <Typography color="text.secondary">{t('ultrateam.waves.localOnly')}</Typography>}
      {!localOnly && teams && teams.length === 0 && <Typography color="text.secondary">{t('ultrateam.waves.none')}</Typography>}
      <Stack spacing={1}>
        {(teams ?? []).slice().reverse().map((team) => {
          const count = (column: string) => team.tasks.filter((task) => task.column === column).length;
          return (
            <Paper key={team.teamId} variant="outlined" role="region" aria-label={`${t('ultrateam.card.label')}: ${team.goal.slice(0, 80)}`} sx={{ p: 1.5, borderRadius: 3 }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography variant="body2" sx={{ fontWeight: 700, flex: 1, minWidth: 200 }}>{team.goal.length > 160 ? `${team.goal.slice(0, 159)}…` : team.goal}</Typography>
                <Chip size="small" color={team.status === 'working' ? 'success' : team.status === 'finished' ? 'info' : 'default'} label={t(`ultrateam.status.${team.status}` as TranslationKey)} />
                <Button size="small" href={`/chat?conversation=${encodeURIComponent(team.conversationId)}`}>{t('ultrateam.waves.openChat')}</Button>
              </Stack>
              <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.75 }}>
                {team.members.map((member) => (
                  <Chip key={member.name} size="small" variant={member.state === 'working' ? 'filled' : 'outlined'} color={member.state === 'working' ? 'success' : 'default'}
                    label={`${member.name} · ${t(`ultrateam.role.${member.role}` as TranslationKey)} · ${t(`ultrateam.member.${member.state}` as TranslationKey)}`} />
                ))}
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                {t('ultrateam.column.todo')} {count('todo')} · {t('ultrateam.column.doing')} {count('doing')} · {t('ultrateam.column.review')} {count('review')} · {t('ultrateam.column.done')} {count('done')}
                {team.messages.length ? ` · ${t('ultrateam.messages')} ${team.messages.length}` : ''}
              </Typography>
            </Paper>
          );
        })}
      </Stack>
    </Box>
  );
}
