'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, Collapse, IconButton, Paper, Stack, Tooltip, Typography } from '@mui/material';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { UltrateamView, UltrateamViewMember, UltrateamViewTask } from '@/shared/types/ultrateam';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

/** How often a working team is read again while its chat is on screen. */
const WORKING_REFRESH_MS = 3_000;
const MESSAGES_SHOWN = 8;
const COLUMNS: Array<{ id: UltrateamViewTask['column']; label: TranslationKey }> = [
  { id: 'todo', label: 'ultrateam.column.todo' },
  { id: 'doing', label: 'ultrateam.column.doing' },
  { id: 'review', label: 'ultrateam.column.review' },
  { id: 'done', label: 'ultrateam.column.done' },
];

async function readTeams(conversationId: string): Promise<UltrateamView[]> {
  const response = await fetch(`/api/ultrateam?conversationId=${encodeURIComponent(conversationId)}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return ((await response.json()) as { teams: UltrateamView[] }).teams;
}

async function act(teamId: string, body: Record<string, string>): Promise<void> {
  const response = await fetch(`/api/ultrateam/${encodeURIComponent(teamId)}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const answer = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(answer?.error ?? `HTTP ${response.status}`);
  }
}

function memberColor(state: UltrateamViewMember['state']): 'success' | 'default' | 'info' | 'warning' {
  return state === 'working' ? 'success' : state === 'done' ? 'info' : state === 'stopped' ? 'warning' : 'default';
}

const TeamCard: React.FC<{ team: UltrateamView; onChanged: () => void }> = ({ team, onChanged }) => {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [showAllMessages, setShowAllMessages] = useState(false);
  const [open, setOpen] = useState(team.status === 'working' || team.status === 'paused');
  const live = team.status === 'working' || team.status === 'paused';

  const run = async (body: Record<string, string>) => {
    setBusy(true);
    setFailure(null);
    try { await act(team.teamId, body); onChanged(); }
    catch (error) { setFailure(t('ultrateam.action.failed', { error: error instanceof Error ? error.message : String(error) })); }
    finally { setBusy(false); }
  };

  const statusText = team.status === 'paused' && team.pausedBy === 'chat-stopped' ? t('ultrateam.status.pausedChat') : t(`ultrateam.status.${team.status}` as TranslationKey);
  const messages = showAllMessages ? team.messages : team.messages.slice(-MESSAGES_SHOWN);
  const who = (name: string) => name === 'team' ? t('ultrateam.messages.team') : name === 'root' ? t('ultrateam.messages.chat') : name;

  return (
    <Paper variant="outlined" role="region" aria-label={t('ultrateam.card.label')} data-ultrateam={team.teamId} sx={{ borderRadius: 3, p: 1.5, mb: 1 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <GroupsOutlinedIcon fontSize="small" color="primary" aria-hidden />
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{t('ultrateam.card.label')}</Typography>
        <Chip size="small" color={team.status === 'working' ? 'success' : team.status === 'finished' ? 'info' : team.status === 'paused' ? 'warning' : 'default'} label={statusText} />
        {team.checklist && <Chip size="small" variant="outlined" label={t('ultrateam.checklist', { summary: team.checklist })} />}
        <Box sx={{ flex: 1 }} />
        {team.status === 'working' && <Button size="small" disabled={busy} onClick={() => { void run({ action: 'pause' }); }}>{t('ultrateam.action.pause')}</Button>}
        {team.status === 'paused' && <Button size="small" disabled={busy} onClick={() => { void run({ action: 'resume' }); }}>{t('ultrateam.action.resume')}</Button>}
        {live && <Button size="small" color="warning" disabled={busy} onClick={() => { void run({ action: 'stop' }); }}>{t('ultrateam.action.stop')}</Button>}
        <IconButton size="small" aria-expanded={open} aria-label={t('ultrateam.card.label')} onClick={() => setOpen((value) => !value)}>
          <ExpandMoreRoundedIcon fontSize="small" sx={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 120ms' }} />
        </IconButton>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('ultrateam.card.goal', { goal: team.goal.length > 240 ? `${team.goal.slice(0, 239)}…` : team.goal })}</Typography>
      {failure && <Alert severity="warning" sx={{ mt: 1 }}>{failure}</Alert>}
      <Collapse in={open}>
        <Typography variant="caption" color="text.secondary" component="h3" sx={{ display: 'block', mt: 1 }}>{t('ultrateam.members')}</Typography>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }} role="list" aria-label={t('ultrateam.members')}>
          {team.members.map((member) => (
            <Paper key={member.name} variant="outlined" role="listitem" sx={{ px: 1, py: 0.5, borderRadius: 2 }}>
              <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>{member.name}</Typography>
                <Chip size="small" variant="outlined" label={t(`ultrateam.role.${member.role}` as TranslationKey)} />
                <Chip size="small" color={memberColor(member.state)} label={t(`ultrateam.member.${member.state}` as TranslationKey)} />
                {member.outside && <Chip size="small" variant="outlined" label={t('ultrateam.member.outside', { program: member.outside })} />}
                {member.turns > 0 && <Typography variant="caption" color="text.secondary">{t('ultrateam.member.turns', { count: member.turns })}</Typography>}
                {member.unread > 0 && <Typography variant="caption" color="text.secondary">{t('ultrateam.member.unread', { count: member.unread })}</Typography>}
                {live && member.state !== 'stopped' && member.state !== 'done' && (
                  <Tooltip title={t('ultrateam.action.stopMember', { name: member.name })}>
                    <IconButton size="small" aria-label={t('ultrateam.action.stopMember', { name: member.name })} disabled={busy} onClick={() => { void run({ action: 'stop-member', member: member.name }); }}>
                      <ActionIcon.Stop fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
              </Stack>
              {member.lastError && <Typography variant="caption" color="warning.main" sx={{ display: 'block', maxWidth: 360 }}>{member.lastError}</Typography>}
            </Paper>
          ))}
        </Stack>
        <Typography variant="caption" color="text.secondary" component="h3" sx={{ display: 'block', mt: 1 }}>{t('ultrateam.board')}</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' }, gap: 1, mt: 0.5 }}>
          {COLUMNS.map((column) => {
            const tasks = team.tasks.filter((task) => task.column === column.id);
            return (
              <Box key={column.id} role="group" aria-label={t(column.label)} sx={{ bgcolor: 'action.hover', borderRadius: 2, p: 0.75, minHeight: 56 }}>
                <Typography variant="caption" sx={{ fontWeight: 700 }}>{t(column.label)} · {tasks.length}</Typography>
                {tasks.length === 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.column.empty')}</Typography>}
                {tasks.map((task) => (
                  <Paper key={task.taskId} variant="outlined" sx={{ p: 0.5, mt: 0.5, borderRadius: 1.5 }}>
                    <Typography variant="caption" sx={{ display: 'block', fontWeight: 600 }}>{task.taskId}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{task.title}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {t('ultrateam.task.by', { name: task.assignee })}{task.round && task.round > 1 ? ` · ${t('ultrateam.task.round', { count: task.round })}` : ''}{task.checklist ? ` · ${task.checklist}` : ''}
                    </Typography>
                  </Paper>
                ))}
              </Box>
            );
          })}
        </Box>
        <Typography variant="caption" color="text.secondary" component="h3" sx={{ display: 'block', mt: 1 }}>{t('ultrateam.messages')}</Typography>
        {team.messages.length === 0 && <Typography variant="caption" color="text.secondary">{t('ultrateam.messages.none')}</Typography>}
        <Stack spacing={0.5} sx={{ mt: 0.5 }} role="list" aria-label={t('ultrateam.messages')}>
          {messages.map((message) => (
            <Box key={message.messageId} role="listitem">
              <Typography variant="caption" sx={{ fontWeight: 600 }}>{t('ultrateam.messages.to', { from: who(message.from), to: who(message.to) })}</Typography>
              {message.kind && <Chip size="small" variant="outlined" label={message.kind} sx={{ ml: 0.5, height: 18 }} />}
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{message.text}</Typography>
            </Box>
          ))}
        </Stack>
        {team.messages.length > MESSAGES_SHOWN && (
          <Button size="small" onClick={() => setShowAllMessages((value) => !value)}>{showAllMessages ? '−' : `+${team.messages.length - MESSAGES_SHOWN}`}</Button>
        )}
        {team.result && (
          <>
            <Typography variant="caption" color="text.secondary" component="h3" sx={{ display: 'block', mt: 1 }}>{t('ultrateam.result')}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{team.result}</Typography>
          </>
        )}
      </Collapse>
    </Paper>
  );
};

/**
 * The chat's Ultrateams (#1706 step 5) above the message box: members and what
 * each is doing, the board's columns, the latest messages, and buttons to pause
 * or stop the team or stop one member.
 */
/** What changes when the team brings something into the chat: its status, its messages and its answer. */
function progressMark(teams: UltrateamView[]): string {
  return teams.map((team) => `${team.teamId}:${team.status}:${team.messages.length}:${team.result ? 1 : 0}`).join('|');
}

/** For a while after a team finished, the chat keeps looking for the turn that writes the final answer. */
const AFTER_FINISH_MS = 2 * 60_000;

const UltrateamCard: React.FC<{ conversationId: string; refreshKey: string; onProgress?: () => void }> = ({ conversationId, refreshKey, onProgress }) => {
  const [teams, setTeams] = useState<{ conversationId: string; teams: UltrateamView[] } | null>(null);
  const request = useRef(0);
  const markRef = useRef<{ conversationId: string; mark: string } | null>(null);
  const [followingFinish, setFollowingFinish] = useState(false);
  const load = useCallback(() => {
    const id = ++request.current;
    // A failed read keeps the card as last shown until the next refresh.
    return readTeams(conversationId).then((next) => {
      if (id !== request.current) return;
      setTeams({ conversationId, teams: next });
      // The team's answer and its questions arrive as turns FLUJO starts itself: the chat reads itself again.
      const mark = progressMark(next);
      const previous = markRef.current;
      const justFinished = next.some((team) => team.finishedAt && Date.now() - team.finishedAt < AFTER_FINISH_MS);
      if (previous?.conversationId === conversationId && (previous.mark !== mark || justFinished)) onProgress?.();
      markRef.current = { conversationId, mark };
      setFollowingFinish(justFinished);
    }, () => undefined);
  }, [conversationId, onProgress]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  const shown = teams?.conversationId === conversationId ? teams.teams : [];
  const working = shown.some((team) => team.status === 'working');
  useInterval(() => { if (document.visibilityState === 'visible') void load(); }, working || followingFinish ? WORKING_REFRESH_MS : null);
  if (!shown.length) return null;
  return <Box sx={{ px: { xs: 1, md: 2 } }}>{shown.map((team) => <TeamCard key={team.teamId} team={team} onChanged={() => { void load(); }} />)}</Box>;
};

export default UltrateamCard;
