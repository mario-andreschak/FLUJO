'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Divider,
  IconButton,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import type { MeetingEvent, MeetingRecord } from '@/shared/types/meeting';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { meetingsService } from '@/frontend/services/meetings';
import { meetingParticipantSourceLabel } from '@/frontend/components/Meetings/meetingParticipantPresentation';

const POLL_MS = 2_500;

interface ConsultBundle {
  meeting: MeetingRecord;
  events: MeetingEvent[];
  teams: UltrateamView[];
}

const SingleConsultCard: React.FC<{
  bundle: ConsultBundle;
  onChanged: () => void;
}> = ({ bundle, onChanged }) => {
  const { t } = useI18n();
  const router = useRouter();
  const { meeting, events, teams } = bundle;
  const [expanded, setExpanded] = useState(true);
  const [followUp, setFollowUp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const running =
    meeting.status === 'running'
    || teams.some((team) => team.status === 'working');

  const latestSpokeByParticipant = new Map<string, string>();
  for (const event of events) {
    if (event.type === 'participant:spoke') {
      latestSpokeByParticipant.set(event.participantId, event.content);
    }
  }

  const handleNextRound = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || meeting.status === 'running') return;
    setBusy(true);
    setError(null);
    try {
      await meetingsService.resume(meeting.id, followUp.trim() || undefined);
      setFollowUp('');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePromote = async () => {
    setBusy(true);
    setError(null);
    try {
      await meetingsService.promoteToMeeting(meeting.id, { includeHost: meeting.participants.length < 2 });
      router.push(`/meetings?meeting=${encodeURIComponent(meeting.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddUltrateam = async () => {
    setBusy(true);
    setError(null);
    try {
      const goal = followUp.trim() || meeting.origin?.ask || meeting.title;
      await meetingsService.commissionTeam(meeting.id, {
        goal,
        title: `Consult team · ${meeting.title.slice(0, 50)}`,
        members: [
          { name: 'planner', role: 'lead' },
          { name: 'builder', role: 'builder' },
          { name: 'reviewer', role: 'reviewer' },
        ],
      });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Paper
      variant="outlined"
      role="region"
      aria-label={t('chat.consult.cardTitle')}
      data-consult-meeting={meeting.id}
      sx={{ borderRadius: 3, px: 1.5, py: 1, mb: 1 }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <ForumOutlinedIcon fontSize="small" color="primary" aria-hidden />
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
          {t('chat.consult.cardTitle')}
        </Typography>
        <Chip
          size="small"
          color={running ? 'info' : meeting.status === 'error' ? 'error' : 'success'}
          label={running ? t('chainChat.statusRunning') : t('chat.consult.roundCount', { count: Math.max(1, meeting.roundNumber) })}
        />
        {meeting.participants.map((p) => (
          <Chip
            key={p.id}
            size="small"
            variant="outlined"
            label={`${p.name} (${meetingParticipantSourceLabel(p, t)})`}
          />
        ))}
        <Box sx={{ flex: 1 }} />
        <Button
          size="small"
          startIcon={<GroupsOutlinedIcon fontSize="small" />}
          disabled={busy}
          onClick={() => void handleAddUltrateam()}
        >
          {t('chat.consult.addTeam')}
        </Button>
        <Button
          size="small"
          variant="outlined"
          endIcon={<OpenInNewRoundedIcon fontSize="small" />}
          disabled={busy || meeting.status === 'running'}
          onClick={() => void handlePromote()}
        >
          {t('chat.consult.promote')}
        </Button>
        <IconButton
          size="small"
          onClick={() => setExpanded((prev) => !prev)}
          aria-label={expanded ? 'Collapse' : 'Expand'}
        >
          {expanded ? <ExpandLessRoundedIcon fontSize="small" /> : <ExpandMoreRoundedIcon fontSize="small" />}
        </IconButton>
      </Stack>

      <Collapse in={expanded}>
        <Stack spacing={1} sx={{ mt: 1 }}>
          {meeting.participants.map((p) => {
            const reply = latestSpokeByParticipant.get(p.id);
            return (
              <Box
                key={p.id}
                sx={{
                  p: 1,
                  borderRadius: 1.5,
                  bgcolor: 'action.hover',
                }}
              >
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 0.25 }}>
                  <Typography variant="caption" sx={{ fontWeight: 700 }}>
                    {p.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {meetingParticipantSourceLabel(p, t)}
                  </Typography>
                  {(p.status === 'running' || p.status === 'waiting') && <CircularProgress size={12} />}
                </Stack>
                {p.error ? (
                  <Typography variant="body2" color="error.main">
                    {p.error}
                  </Typography>
                ) : reply ? (
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                    {reply}
                  </Typography>
                ) : (
                  <Typography variant="caption" color="text.secondary">
                    {meeting.status === 'running' ? 'Thinking…' : 'Silent'}
                  </Typography>
                )}
              </Box>
            );
          })}

          {teams.map((team) => (
            <Box
              key={team.teamId}
              sx={{ p: 1, borderRadius: 1.5, border: 1, borderColor: 'divider' }}
            >
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <GroupsOutlinedIcon fontSize="small" color="secondary" />
                <Typography variant="caption" sx={{ fontWeight: 700 }}>
                  Ultrateam: {team.title ?? team.goal}
                </Typography>
                <Chip size="small" label={team.status} color={team.status === 'finished' ? 'success' : 'info'} />
              </Stack>
              {team.result && (
                <Typography variant="body2" sx={{ mt: 0.5, whiteSpace: 'pre-wrap' }}>
                  {team.result}
                </Typography>
              )}
            </Box>
          ))}

          {meeting.status !== 'running' && (
            <>
              <Divider />
              <Stack
                component="form"
                onSubmit={handleNextRound}
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center' }}
              >
                <TextField
                  size="small"
                  fullWidth
                  placeholder={t('chat.consult.followUpPlaceholder')}
                  value={followUp}
                  onChange={(e) => setFollowUp(e.target.value)}
                  disabled={busy}
                />
                <Button
                  type="submit"
                  size="small"
                  variant="contained"
                  endIcon={<SendRoundedIcon fontSize="small" />}
                  disabled={busy}
                  sx={{ whiteSpace: 'nowrap' }}
                >
                  {t('chat.consult.sendRound')}
                </Button>
              </Stack>
            </>
          )}

          {error && (
            <Alert severity="warning" onClose={() => setError(null)}>
              {error}
            </Alert>
          )}
        </Stack>
      </Collapse>
    </Paper>
  );
};

const ChatConsultCard: React.FC<{
  conversationId: string;
  refreshKey: string;
  onProgress?: () => void;
}> = ({ conversationId, refreshKey, onProgress }) => {
  const [bundles, setBundles] = useState<{ conversationId: string; items: ConsultBundle[] } | null>(null);
  const reqRef = useRef(0);
  const markRef = useRef<string>('');

  const load = useCallback(async () => {
    const reqId = ++reqRef.current;
    try {
      const summaries = await meetingsService.listForConversation(conversationId);
      if (reqId !== reqRef.current) return;
      if (summaries.length === 0) {
        setBundles({ conversationId, items: [] });
        return;
      }
      const details = await Promise.all(
        summaries.slice(0, 5).map(async (s) => {
          const [detail, teams] = await Promise.all([
            meetingsService.get(s.id),
            meetingsService.listTeams(s.id).catch(() => [] as UltrateamView[]),
          ]);
          return { meeting: detail.meeting, events: detail.events, teams };
        }),
      );
      if (reqId !== reqRef.current) return;
      setBundles({ conversationId, items: details });
      const mark = details
        .map((d) => `${d.meeting.id}:${d.meeting.status}:${d.meeting.lastEventSeq}:${d.teams.map((t) => `${t.teamId}:${t.status}`).join(',')}`)
        .join('|');
      if (markRef.current && markRef.current !== mark) {
        onProgress?.();
      }
      markRef.current = mark;
    } catch {
      // Non-fatal: keep previous state on transient poll failure.
    }
  }, [conversationId, onProgress]);

  useEffect(() => {
    markRef.current = '';
    void load();
  }, [load, refreshKey]);

  const shown = bundles?.conversationId === conversationId ? bundles.items : [];
  const active = shown.some(
    (b) => b.meeting.status === 'running' || b.teams.some((t) => t.status === 'working'),
  );
  useInterval(
    () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void load();
      }
    },
    active ? POLL_MS : null,
  );

  if (shown.length === 0) return null;

  return (
    <Box sx={{ px: { xs: 1, md: 2 } }}>
      {shown.map((bundle) => (
        <SingleConsultCard
          key={bundle.meeting.id}
          bundle={bundle}
          onChanged={() => void load()}
        />
      ))}
    </Box>
  );
};

export default ChatConsultCard;
