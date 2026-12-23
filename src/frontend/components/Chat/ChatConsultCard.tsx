'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import type { MeetingEvent, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useFreshRead, useOnScreen } from '@/frontend/hooks/useFreshRead';
import { meetingsService } from '@/frontend/services/meetings';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { meetingParticipantSourceLabel } from '@/frontend/components/Meetings/meetingParticipantPresentation';
import MeetingTeams, { CommissionTeamDialog } from '@/frontend/components/Meetings/MeetingTeams';
import { ChatMarkdownContent } from './ChatMarkdown';
import { consultRound, type GuestOutcome } from './consultRound';
import FleetRunNote from './FleetRunNote';

const POLL_MS = 2_500;
/** A chat shows its newest second opinions, every running one and any with unsent text; the answers of older ones stay in the chat itself. */
const SHOWN_CONSULTS = 5;
const QUESTION_CHARS = 120;
/** What all cards together may take of the window, so the chat above and the message box below always stay in view. */
const CARDS_MAX_HEIGHT = { xs: '34dvh', md: '40dvh' };

interface ConsultBundle {
  meeting: MeetingRecord;
  events: MeetingEvent[];
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function shortQuestion(ask: string): string {
  const letters = [...ask.replace(/\s+/g, ' ').trim()];
  return letters.length > QUESTION_CHARS ? `${letters.slice(0, QUESTION_CHARS - 1).join('').trimEnd()}…` : letters.join('');
}

const GuestAnswer: React.FC<{ guest: MeetingParticipant; outcome: GuestOutcome }> = ({ guest, outcome }) => {
  const { t } = useI18n();
  return (
    <Box role="group" aria-label={guest.name} data-guest-outcome={outcome.kind} sx={{ p: 1, borderRadius: 1.5, bgcolor: 'action.hover', minWidth: 0 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.25 }}>
        <Typography variant="caption" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{guest.name}</Typography>
        <Typography variant="caption" color="text.secondary">{meetingParticipantSourceLabel(guest, t)}</Typography>
      </Stack>
      {outcome.kind === 'answered' && (
        <Box sx={{ overflowWrap: 'anywhere' }}><ChatMarkdownContent>{outcome.content}</ChatMarkdownContent></Box>
      )}
      {outcome.kind === 'failed' && (
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'flex-start', color: 'error.main' }}>
          <ErrorOutlineRounded fontSize="small" aria-hidden />
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{t('chat.consult.guestFailed', { error: outcome.reason })}</Typography>
        </Stack>
      )}
      {(outcome.kind === 'answered' || outcome.kind === 'failed') && outcome.fleetRun && <FleetRunNote run={outcome.fleetRun} showNotice />}
      {outcome.kind === 'working' && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <CircularProgress size={12} aria-hidden />
          <Typography variant="caption" color="text.secondary">{t('meetings.participant.thinking')}</Typography>
        </Stack>
      )}
      {(outcome.kind === 'silent' || outcome.kind === 'stopped' || outcome.kind === 'waiting') && (
        <Typography variant="caption" color="text.secondary">
          {t(outcome.kind === 'silent' ? 'chat.consult.noAnswer' : outcome.kind === 'stopped' ? 'chat.consult.stoppedEarly' : 'meetings.participant.waiting')}
        </Typography>
      )}
    </Box>
  );
};

const SingleConsultCard: React.FC<{
  bundle: ConsultBundle;
  newest: boolean;
  /** Reads the new state; settles when that read has ended. */
  onChanged: () => Promise<void>;
  /** Whether the follow-up field holds text that was not sent. */
  onDraft: (unsent: boolean) => void;
  onProgress?: () => void;
}> = ({ bundle, newest, onChanged, onDraft, onProgress }) => {
  const { t, formatDate } = useI18n();
  const onScreen = useOnScreen();
  const router = useRouter();
  const { meeting, events } = bundle;
  const bodyId = useId();
  const titleId = useId();
  const questionId = useId();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [startedOpen, setStartedOpen] = useState(false);
  const [followUp, setFollowUp] = useState('');
  const [teamOpen, setTeamOpen] = useState(false);
  const [startedTeam, setStartedTeam] = useState<string>();
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const question = shortQuestion(meeting.origin?.ask ?? '')
    || t('chat.consult.noQuestion', { time: formatDate(meeting.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) });
  const running = meeting.status === 'running';
  // The newest, a running one and one with a team open by themselves, and stay open when that ends: the answers have just arrived.
  const opensItself = newest || running || Boolean(meeting.teamIds?.length);
  if (!startedOpen && opensItself) setStartedOpen(true);
  const expanded = chosen ?? (startedOpen || opensItself);
  const round = consultRound(meeting, events);
  const count = Math.max(1, meeting.roundNumber);
  const status = (() => {
    if (running) return { color: 'info', label: t('chat.consult.asking') } as const;
    if (meeting.status === 'cancelled') return { color: 'warning', label: t('meetings.status.cancelled') } as const;
    if (meeting.status === 'error') return { color: 'error', label: t('meetings.status.error') } as const;
    if (round.failed > 0) return { color: 'warning', label: t('chat.consult.someFailed', { answered: round.answered, total: meeting.participants.length }) } as const;
    return { color: 'success', label: t('chat.consult.roundCount', { count }) } as const;
  })();

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try { await action(); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  };

  const write = (text: string) => {
    setFollowUp(text);
    onDraft(Boolean(text.trim()));
  };
  const nextRound = (event: React.FormEvent) => {
    event.preventDefault();
    if (running) return;
    void run(async () => {
      await meetingsService.resume(meeting.id, followUp.trim() || undefined);
      write('');
      await onChanged();
    });
  };
  const stop = () => void run(async () => {
    await meetingsService.cancel(meeting.id);
    await onChanged();
  });
  const promote = () => void run(async () => {
    await meetingsService.promoteToMeeting(meeting.id, { includeHost: meeting.participants.length < 2 });
    if (onScreen.current) router.push(`/meetings?meeting=${encodeURIComponent(meeting.id)}`);
  });

  return (
    <Paper
      variant="outlined"
      role="region"
      aria-labelledby={`${titleId} ${questionId}`}
      data-consult-meeting={meeting.id}
      sx={{ borderRadius: 3, px: 1.5, py: 1, mb: 1 }}
    >
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', position: 'sticky', top: 0, zIndex: 2, bgcolor: 'background.paper' }}>
        <ForumOutlinedIcon fontSize="small" color="primary" aria-hidden />
        <Typography id={titleId} variant="subtitle2" sx={{ fontWeight: 700 }}>{t('chat.consult.cardTitle')}</Typography>
        <Box role="status" sx={{ display: 'inline-flex' }}><Chip size="small" color={status.color} label={status.label} /></Box>
        <Box sx={{ flex: 1 }} />
        {running && (
          <Button size="small" color="error" variant="outlined" startIcon={<ActionIcon.Stop />} disabled={busy} onClick={stop}>{t('chat.consult.stop')}</Button>
        )}
        <Button size="small" startIcon={<GroupsOutlinedIcon fontSize="small" />} disabled={busy} onClick={() => setTeamOpen(true)}>
          {t('chat.consult.addTeam')}
        </Button>
        {!running && (
          <Button size="small" variant="outlined" endIcon={<OpenInNewRoundedIcon fontSize="small" />} disabled={busy} onClick={promote}>{t('chat.consult.promote')}</Button>
        )}
        <IconButton size="small" onClick={() => { setChosen(!expanded); setStartedTeam(undefined); }} aria-expanded={expanded} aria-controls={bodyId} aria-label={t(expanded ? 'chat.consult.hideAnswers' : 'chat.consult.showAnswers')}>
          {expanded ? <ExpandLessRoundedIcon fontSize="small" /> : <ExpandMoreRoundedIcon fontSize="small" />}
        </IconButton>
      </Stack>
      <Typography id={questionId} variant="body2" color="text.secondary" sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>{question}</Typography>
      {failure && <Alert severity="warning" sx={{ mt: 1 }} onClose={() => setFailure(null)}>{t('chat.remote.failed', { error: failure })}</Alert>}

      <Collapse in={expanded} id={bodyId} onEnter={() => setOpening(true)} onEntered={() => setOpening(false)} onExit={() => setOpening(false)}>
        <Stack spacing={1} sx={{ mt: 1 }}>
          {meeting.error && <Alert severity="error">{meeting.error}</Alert>}
          {meeting.participants.map((guest) => (
            <GuestAnswer key={guest.id} guest={guest} outcome={round.outcomes.get(guest.id) ?? { kind: 'waiting' }} />
          ))}
          <MeetingTeams meeting={meeting} onProgress={onProgress} revealTeam={opening ? undefined : startedTeam} />
        </Stack>
        {!running && (
          <Stack component="form" onSubmit={nextRound} direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 1.25, alignItems: { sm: 'center' } }}>
            <TextField size="small" fullWidth label={t('chat.consult.followUpPlaceholder')} value={followUp} onChange={(event) => write(event.target.value)} disabled={busy} slotProps={{ htmlInput: { maxLength: 12_000 } }} />
            <Button type="submit" size="small" variant="contained" endIcon={<SendRoundedIcon fontSize="small" />} disabled={busy} sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}>{t('chat.consult.sendRound')}</Button>
          </Stack>
        )}
      </Collapse>
      <CommissionTeamDialog
        open={teamOpen}
        meeting={meeting}
        suggestedGoal={followUp.trim() || meeting.origin?.ask || meeting.title}
        onClose={() => setTeamOpen(false)}
        onStarted={(teamId) => {
          setChosen(true);
          setStartedTeam(teamId);
          void onChanged();
        }}
      />
    </Paper>
  );
};

interface ChatConsultCardProps {
  conversationId: string;
  refreshKey: string;
  onProgress?: () => void;
}

const ConsultsOfChat: React.FC<ChatConsultCardProps> = ({ conversationId, refreshKey, onProgress }) => {
  const { t } = useI18n();
  const [consults, setConsults] = useState<ConsultBundle[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const lastGood = useRef(new Map<string, ConsultBundle>());
  const drafts = useRef(new Set<string>());
  const markRef = useRef<string | null>(null);

  const { readNow, readWhenIdle } = useFreshRead(
    async () => {
      const summaries = (await meetingsService.listForConversation(conversationId))
        .toSorted((left, right) => right.createdAt - left.createdAt)
        .filter(({ id, status }, index) => index < SHOWN_CONSULTS || status === 'running' || drafts.current.has(id));
      const details = await Promise.allSettled(summaries.map((summary) => meetingsService.get(summary.id)));
      return summaries.map(({ id }, index) => ({ id, detail: details[index] }));
    },
    (reads) => {
      const read = reads.flatMap(({ id, detail }) => {
        const bundle = detail.status === 'fulfilled' ? detail.value : lastGood.current.get(id);
        return bundle ? [{ meeting: bundle.meeting, events: bundle.events }] : [];
      });
      // Text typed while this read was under way must not go with its card.
      const typedMeanwhile = [...lastGood.current.values()]
        .filter(({ meeting }) => drafts.current.has(meeting.id) && !reads.some(({ id }) => id === meeting.id));
      const items = [...read, ...typedMeanwhile].toSorted((left, right) => right.meeting.createdAt - left.meeting.createdAt);
      lastGood.current = new Map(items.map((item) => [item.meeting.id, item]));
      setConsults(items);
      const failed = reads.map(({ detail }) => detail).find((detail) => detail.status === 'rejected');
      setProblem(failed ? t(items.length > 0 ? 'chat.consult.readSomeFailed' : 'chat.consult.readFailed', { error: errorText(failed.reason) }) : null);
      const mark = items.map(({ meeting, events }) => `${meeting.id}:${meeting.status}:${events.length}`).join('|');
      if (markRef.current !== null && markRef.current !== mark) onProgress?.();
      markRef.current = mark;
    },
    (error) => setProblem(t('chat.consult.readFailed', { error: errorText(error) })),
  );

  useEffect(() => { void readNow(); }, [readNow, refreshKey]);

  const active = consults.some(({ meeting }) => meeting.status === 'running');
  useInterval(() => { if (document.visibilityState === 'visible') readWhenIdle(); }, active || problem ? POLL_MS : null);

  if (consults.length === 0 && !problem) return null;
  return (
    <Box data-testid="chat-second-opinions" sx={{ px: { xs: 1, md: 2 }, maxHeight: CARDS_MAX_HEIGHT, overflowY: 'auto', overscrollBehavior: 'contain', scrollPaddingTop: { xs: 96, md: 56 } }}>
      {problem && <Alert severity="warning" sx={{ mb: 1 }}>{problem}</Alert>}
      {consults.map((bundle, index) => (
        <SingleConsultCard
          key={bundle.meeting.id}
          bundle={bundle}
          newest={index === 0}
          onChanged={readNow}
          onDraft={(unsent) => { drafts.current[unsent ? 'add' : 'delete'](bundle.meeting.id); }}
          onProgress={onProgress}
        />
      ))}
    </Box>
  );
};

/** The chat's second opinions, newest first: who answered what, who failed and why, and one more round. */
const ChatConsultCard: React.FC<ChatConsultCardProps> = (props) => <ConsultsOfChat key={props.conversationId} {...props} />;

export default ChatConsultCard;
