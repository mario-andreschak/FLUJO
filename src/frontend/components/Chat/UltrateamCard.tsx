'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { UltrateamAction, UltrateamView } from '@/shared/types/ultrateam';
import { actOnTeam, readChatTeams, UltrateamRequestError } from '@/frontend/components/Ultrateam/api';
import { teamStatusColor, teamStatusText } from '@/frontend/components/Ultrateam/teamText';
import { UltrateamTeamDialog } from '@/frontend/components/Ultrateam/UltrateamTeamView';

/** How often a working team is read again while its chat is on screen. */
const WORKING_REFRESH_MS = 3_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One team as a compact header: its goal, status, how many members work now, pause, resume, stop and Open. */
export const TeamHeader: React.FC<{ team: UltrateamView; onChanged: () => void; children?: React.ReactNode }> = ({ team, onChanged, children }) => {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const live = team.status === 'working' || team.status === 'paused';
  const working = team.members.filter((member) => member.state === 'working').length;
  const failed = team.members.filter((member) => member.state === 'failed');

  const run = async (action: UltrateamAction) => {
    setBusy(true);
    setFailure(null);
    try { await actOnTeam(team.teamId, action); onChanged(); }
    catch (error) { setFailure(t('ultrateam.action.failed', { error: errorText(error) })); }
    finally { setBusy(false); }
  };

  return (
    <Paper variant="outlined" role="region" aria-label={t('ultrateam.card.label')} data-ultrateam={team.teamId} sx={{ borderRadius: 3, px: 1.5, py: 1, mb: 1 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <GroupsOutlinedIcon fontSize="small" color="primary" aria-hidden />
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{t('ultrateam.card.label')}</Typography>
        <Chip size="small" color={teamStatusColor(team.status)} label={teamStatusText(team, t)} />
        {live && <Chip size="small" variant="outlined" label={t('ultrateam.card.working', { count: working })} />}
        {team.checklist && <Chip size="small" variant="outlined" label={t('ultrateam.checklist', { summary: team.checklist })} />}
        <Box sx={{ flex: 1 }} />
        {team.status === 'working' && <Button size="small" disabled={busy} onClick={() => { void run({ action: 'pause' }); }}>{t('ultrateam.action.pause')}</Button>}
        {team.status === 'paused' && <Button size="small" disabled={busy} onClick={() => { void run({ action: 'resume' }); }}>{t('ultrateam.action.resume')}</Button>}
        {live && <Button size="small" color="warning" disabled={busy} onClick={() => { void run({ action: 'stop' }); }}>{t('ultrateam.action.stop')}</Button>}
        <Button size="small" variant="outlined" onClick={() => setOpen(true)}>{t('ultrateam.card.open')}</Button>
      </Stack>
      <Typography variant="body2" color="text.secondary" noWrap title={team.goal} sx={{ mt: 0.25 }}>
        {t('ultrateam.card.goal', { goal: team.title ?? team.goal })}
      </Typography>
      {failed.map((member) => (
        <Alert key={member.name} severity="error" sx={{ mt: 1 }} action={<Button size="small" color="inherit" onClick={() => setOpen(true)}>{t('ultrateam.member.replace')}</Button>}>
          {member.name}: {t('ultrateam.member.lastError', { error: member.lastError ?? '' })}
        </Alert>
      ))}
      {failure && <Alert severity="warning" sx={{ mt: 1 }} onClose={() => setFailure(null)}>{failure}</Alert>}
      {children}
      <UltrateamTeamDialog open={open} onClose={() => setOpen(false)} teamId={team.teamId} onChanged={onChanged} />
    </Paper>
  );
};

/** What changes when the team brings something into the chat: its status, its messages, its answer and what it asks the person. */
function progressMark(teams: UltrateamView[]): string {
  return teams.map((team) => `${team.teamId}:${team.status}:${team.messages.length}:${team.result ? 1 : 0}:${team.waitingCalls?.join(',') ?? ''}`).join('|');
}

/** For a while after a team finished, the chat keeps looking for the turn that writes the final answer. */
const AFTER_FINISH_MS = 2 * 60_000;

/**
 * The chat's Ultrateams (#1706 step 5, #1870) above the message box: one compact header per team; Open shows the
 * whole team (members, board, messages and the graph replay).
 */
const UltrateamCard: React.FC<{ conversationId: string; refreshKey: string; onProgress?: () => void }> = ({ conversationId, refreshKey, onProgress }) => {
  const { t } = useI18n();
  const [teams, setTeams] = useState<{ conversationId: string; teams: UltrateamView[] } | null>(null);
  const [problem, setProblem] = useState<{ conversationId: string; message: string } | null>(null);
  const request = useRef(0);
  const markRef = useRef<{ conversationId: string; mark: string } | null>(null);
  const [followingFinish, setFollowingFinish] = useState(false);
  const load = useCallback(() => {
    const id = ++request.current;
    // A failed read keeps the cards as last shown and says why until the next read works.
    return Promise.resolve().then(() => readChatTeams(conversationId)).then((next) => {
      if (id !== request.current) return;
      setTeams({ conversationId, teams: next });
      setProblem(null);
      // The team's answer and its questions arrive as turns FLUJO starts itself: the chat reads itself again.
      const mark = progressMark(next);
      const previous = markRef.current;
      const justFinished = next.some((team) => team.finishedAt && Date.now() - team.finishedAt < AFTER_FINISH_MS);
      if (previous?.conversationId === conversationId && (previous.mark !== mark || justFinished)) onProgress?.();
      markRef.current = { conversationId, mark };
      setFollowingFinish(justFinished);
    }, (error) => {
      if (id !== request.current) return;
      // Teams live on the computer running FLUJO; elsewhere the chat simply shows none ("Teams at work" on the page Automations says why).
      if (error instanceof UltrateamRequestError && error.status === 403) { setTeams({ conversationId, teams: [] }); setProblem(null); return; }
      setProblem({ conversationId, message: errorText(error) });
    });
  }, [conversationId, onProgress]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  const shown = teams?.conversationId === conversationId ? teams.teams : [];
  const shownProblem = problem?.conversationId === conversationId ? problem.message : null;
  const working = shown.some((team) => team.status === 'working');
  useInterval(() => { if (document.visibilityState === 'visible') void load(); }, working || followingFinish || shownProblem ? WORKING_REFRESH_MS : null);
  if (!shown.length && !shownProblem) return null;
  return (
    <Box sx={{ px: { xs: 1, md: 2 } }}>
      {shownProblem && <Alert severity="warning" sx={{ mb: 1 }}>{t('ultrateam.card.readFailed', { error: shownProblem })}</Alert>}
      {shown.map((team) => <TeamHeader key={team.teamId} team={team} onChanged={() => { void load(); }} />)}
    </Box>
  );
};

export default UltrateamCard;
