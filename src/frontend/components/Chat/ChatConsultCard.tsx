'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Alert, Box, Button, CircularProgress, Collapse, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import type { MeetingEvent, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { useIsShown } from '@/frontend/hooks/useIsShown';
import { meetingsService } from '@/frontend/services/meetings';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { meetingParticipantSourceLabel } from '@/frontend/components/Meetings/meetingParticipantPresentation';
import { MeetingErrorAlert, meetingErrorText, meetingTitle } from '@/frontend/components/Meetings/meetingWords';
import MeetingTeams, { CommissionTeamDialog } from '@/frontend/components/Meetings/MeetingTeams';
import { shortGoalText } from './chatGoalText';
import { ChatMarkdownContent } from './ChatMarkdown';
import { consultRound, type GuestOutcome } from './consultRound';
import FleetRunNote from './FleetRunNote';

const POLL_MS = 2_500;
/** What all second opinions together may take of the window, so the chat above and the message box below always stay in view. */
const MAX_HEIGHT = { xs: '34dvh', md: '40dvh' };

interface ConsultBundle {
  meeting: MeetingRecord;
  events: MeetingEvent[];
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Not over yet: somebody answers, or FLUJO has not asked everybody so far. */
const isActive = ({ status }: Pick<MeetingRecord, 'status'>) => status === 'running' || status === 'paused' || status === 'draft';

const GuestAnswer: React.FC<{ guest: MeetingParticipant; outcome: GuestOutcome }> = ({ guest, outcome }) => {
  const { t } = useI18n();
  return (
    <Box role="group" aria-label={guest.name} data-guest-outcome={outcome.kind} sx={{ minWidth: 0 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap', mb: 0.25 }}>
        <Typography variant="body2" sx={{ fontWeight: 650, overflowWrap: 'anywhere' }}>{guest.name}</Typography>
        <Typography variant="caption" color="text.secondary">{meetingParticipantSourceLabel(guest, t)}</Typography>
      </Stack>
      {outcome.kind === 'answered' && (
        <Box sx={{ overflowWrap: 'anywhere' }}><ChatMarkdownContent>{outcome.content}</ChatMarkdownContent></Box>
      )}
      {outcome.kind === 'failed' && (
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'flex-start', color: 'error.main' }}>
          <ErrorOutlineRounded fontSize="small" aria-hidden />
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{t('chat.consult.guestFailed', { error: meetingErrorText(outcome, t) })}</Typography>
        </Stack>
      )}
      {(outcome.kind === 'answered' || outcome.kind === 'failed') && outcome.fleetRun && <FleetRunNote run={outcome.fleetRun} showNotice />}
      {outcome.kind === 'working' && (
        <Typography variant="body2" color="text.secondary">{t(guest.unreachable ? 'chat.sdk.agentUnreachable' : 'meetings.participant.thinking')}</Typography>
      )}
      {(outcome.kind === 'silent' || outcome.kind === 'stopped' || outcome.kind === 'waiting') && (
        <Typography variant="body2" color="text.secondary">
          {t(outcome.kind === 'silent' ? 'chat.consult.noAnswer' : outcome.kind === 'stopped' ? 'chat.consult.stoppedEarly' : 'meetings.participant.waiting')}
        </Typography>
      )}
    </Box>
  );
};

/** One second opinion as one line of the chat: who is being asked or has answered. The answers open on demand. */
const Consult: React.FC<{
  bundle: ConsultBundle;
  /** Reads the new state; settles when that read has ended. */
  onChanged: () => Promise<unknown>;
  /** Whether the question field holds text that was not sent. */
  onDraft: (unsent: boolean) => void;
  onProgress?: () => void;
}> = ({ bundle, onChanged, onDraft, onProgress }) => {
  const { t, formatDate, formatList } = useI18n();
  const isShown = useIsShown();
  const router = useRouter();
  const { meeting, events } = bundle;
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const [asksAgain, setAsksAgain] = useState(false);
  const [question, setQuestion] = useState('');
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [teamOpen, setTeamOpen] = useState(false);
  const [startedTeam, setStartedTeam] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const running = meeting.status === 'running';
  const active = isActive(meeting);
  const round = consultRound(meeting, events);
  const names = formatList(meeting.participants.map(({ name }) => name));
  const someAnswered = t('chat.consult.someAnswered', { answered: round.answered, total: meeting.participants.length });
  const unreachable = running ? meeting.participants.filter((guest) => guest.unreachable && round.outcomes.get(guest.id)?.kind === 'working') : [];
  const line = running ? t('chat.consult.asking', { names })
    : active ? t('chat.consult.notAskedYet', { names })
      : round.answered === meeting.participants.length ? t('chat.consult.answered', { names })
        : round.answered > 0 ? someAnswered
          : t(meeting.status === 'cancelled' ? 'chat.consult.stoppedEarly' : 'chat.consult.nobodyAnswered', { names });
  const failed = !active && round.answered === 0 && meeting.status !== 'cancelled';
  const title = `${t('chat.consult.cardTitle')}: ${shortGoalText(meeting.origin?.ask ?? '') || formatDate(meeting.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}`;

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try { await action(); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  };
  const changing = (action: () => Promise<unknown>) => () => void run(async () => { await action(); await onChanged(); });
  const write = (text: string) => {
    setQuestion(text);
    onDraft(Boolean(text.trim()));
  };
  const goOn = changing(() => meetingsService.resume(meeting.id));
  const stop = changing(() => meetingsService.cancel(meeting.id));
  const putAway = changing(async () => {
    await meetingsService.putAway(meeting.id);
    write('');
  });
  const askAgain = changing(async () => {
    await meetingsService.resume(meeting.id, question.trim() || undefined);
    write('');
    setAsksAgain(false);
  });
  const openAsMeeting = () => void run(async () => {
    await meetingsService.promoteToMeeting(meeting.id, { includeHost: meeting.participants.length < 2 });
    if (isShown.current) router.push(`/meetings?meeting=${encodeURIComponent(meeting.id)}`);
  });
  const choose = (action: () => void) => () => { setMenuAnchor(null); action(); };

  return (
    <Box role="region" aria-label={title} data-consult-meeting={meeting.id} sx={{ py: 0.25 }}>
      <Stack direction="row" spacing={0.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', position: 'sticky', top: 0, zIndex: 1, bgcolor: 'background.default' }}>
        {running
          ? <CircularProgress size={16} aria-hidden />
          : failed ? <ErrorOutlineRounded fontSize="small" color="error" aria-hidden /> : <ForumOutlinedIcon fontSize="small" aria-hidden sx={{ color: 'text.secondary' }} />}
        <Typography role="status" variant="body2" color={failed ? 'error' : 'text.secondary'} sx={{ flex: '1 1 140px', minWidth: 0, overflowWrap: 'anywhere', mx: 0.5 }}>
          {line}
          {running && round.answered > 0 && ` · ${someAnswered}`}
          {unreachable.length > 0 && ` · ${t('chat.consult.unreachable', { names: formatList(unreachable.map(({ name }) => name)) })}`}
        </Typography>
        <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', flexShrink: 0, ml: 'auto' }}>
          <Button size="small" color="inherit" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={bodyId}>
            {t(open ? 'chat.consult.hideAnswers' : 'chat.consult.showAnswers')}
          </Button>
          {active && !running && <Button size="small" color="inherit" disabled={busy} onClick={goOn}>{t('chat.consult.goOn')}</Button>}
          {active && <Button size="small" color="inherit" startIcon={<ActionIcon.Stop fontSize="small" />} disabled={busy} onClick={stop}>{t('chat.consult.stop')}</Button>}
          {!active && <Button size="small" color="inherit" disabled={busy} aria-expanded={asksAgain} onClick={() => setAsksAgain(!asksAgain)}>{t('chat.consult.askAgain')}</Button>}
          <IconButton size="small" aria-label={t('chat.consult.more')} aria-haspopup="menu" aria-expanded={Boolean(menuAnchor)} disabled={busy} onClick={(event) => setMenuAnchor(event.currentTarget)}>
            <MoreHorizRoundedIcon fontSize="small" />
          </IconButton>
          {!active && (
            <Tooltip title={t('chat.consult.putAway')}>
              <span><IconButton size="small" aria-label={t('chat.consult.putAway')} disabled={busy} onClick={putAway}><CloseRoundedIcon fontSize="small" /></IconButton></span>
            </Tooltip>
          )}
        </Stack>
      </Stack>
      <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)}>
        {!active && (
          <MenuItem onClick={choose(openAsMeeting)}>
            <ListItemIcon><OpenInNewRoundedIcon fontSize="small" /></ListItemIcon>
            <ListItemText>{t('chat.consult.promote')}</ListItemText>
          </MenuItem>
        )}
        <MenuItem onClick={choose(() => setTeamOpen(true))}>
          <ListItemIcon><GroupsOutlinedIcon fontSize="small" /></ListItemIcon>
          <ListItemText>{t('meetings.team.commission')}</ListItemText>
        </MenuItem>
      </Menu>
      {failure && <Alert severity="warning" sx={{ my: 0.5 }} onClose={() => setFailure(null)}>{t('chat.remote.failed', { error: failure })}</Alert>}
      {!active && asksAgain && (
        <Stack component="form" onSubmit={(event: React.FormEvent) => { event.preventDefault(); askAgain(); }} direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ py: 0.75, alignItems: { sm: 'flex-end' } }}>
          <TextField autoFocus size="small" fullWidth multiline maxRows={6} label={t('chat.consult.askPlaceholder')} helperText={t('chat.consult.askAgainHelp')} value={question} onChange={(event) => write(event.target.value)} disabled={busy} />
          <Button type="submit" size="small" variant="contained" disabled={busy} sx={{ flexShrink: 0 }}>{t('chat.consult.start')}</Button>
        </Stack>
      )}
      <Collapse in={open} id={bodyId}>
        <Stack spacing={1.5} sx={{ py: 1, pl: { sm: 3.5 } }}>
          {meeting.origin?.ask && <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{meeting.origin.ask}</Typography>}
          <MeetingErrorAlert meeting={meeting} />
          {meeting.participants.map((guest) => (
            <GuestAnswer key={guest.id} guest={guest} outcome={round.outcomes.get(guest.id) ?? { kind: 'waiting' }} />
          ))}
        </Stack>
      </Collapse>
      <MeetingTeams meeting={meeting} onProgress={onProgress} revealTeam={startedTeam} />
      <CommissionTeamDialog
        open={teamOpen}
        meeting={meeting}
        suggestedGoal={question.trim() || meeting.origin?.ask || meetingTitle(meeting, t)}
        onClose={() => setTeamOpen(false)}
        onStarted={(teamId) => {
          setStartedTeam(teamId);
          void onChanged();
        }}
      />
    </Box>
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
  /** A request that reached nobody fails as a TypeError in every browser, with words only a developer knows. */
  const problemOf = (error: unknown, words: 'chat.consult.readSomeFailed' | 'chat.consult.readFailed') => (
    error instanceof TypeError ? t('chat.consult.flujoAway') : t(words, { error: errorText(error) })
  );

  const { readNow, readWhenIdle } = useFreshRead(
    async () => {
      const summaries = (await meetingsService.listForConversation(conversationId))
        .toSorted((left, right) => right.createdAt - left.createdAt)
        .filter((meeting, index) => drafts.current.has(meeting.id) || isActive(meeting)
          || (!meeting.origin?.putAway && (index === 0 || Boolean(meeting.teamIds?.length))));
      const details = await Promise.allSettled(summaries.map(async ({ id, updatedAt }) => {
        const known = lastGood.current.get(id);
        return known && known.meeting.updatedAt === updatedAt ? known : meetingsService.get(id);
      }));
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
      setProblem(failed ? problemOf(failed.reason, items.length > 0 ? 'chat.consult.readSomeFailed' : 'chat.consult.readFailed') : null);
      const mark = items.map(({ meeting, events }) => `${meeting.id}:${meeting.status}:${events.length}`).join('|');
      if (markRef.current !== null && markRef.current !== mark) onProgress?.();
      markRef.current = mark;
    },
    (error) => setProblem(problemOf(error, 'chat.consult.readFailed')),
  );

  useEffect(() => { void readNow(); }, [readNow, refreshKey]);

  const active = consults.some(({ meeting }) => isActive(meeting));
  useInterval(() => { if (document.visibilityState === 'visible') readWhenIdle(); }, active || problem ? POLL_MS : null);

  if (consults.length === 0 && !problem) return null;
  return (
    <Box data-testid="chat-second-opinions" sx={{ px: { xs: 1, md: 2 }, maxHeight: MAX_HEIGHT, overflowY: 'auto', overscrollBehavior: 'contain' }}>
      {problem && <Alert severity="warning" sx={{ mb: 1 }}>{problem}</Alert>}
      {consults.map((bundle) => (
        <Consult
          key={bundle.meeting.id}
          bundle={bundle}
          onChanged={readNow}
          onDraft={(unsent) => { drafts.current[unsent ? 'add' : 'delete'](bundle.meeting.id); }}
          onProgress={onProgress}
        />
      ))}
    </Box>
  );
};

/** The chat's newest second opinion and those that are not over yet: one quiet line each until the person opens it. */
const ChatConsultCard: React.FC<ChatConsultCardProps> = (props) => <ConsultsOfChat key={props.conversationId} {...props} />;

export default ChatConsultCard;
