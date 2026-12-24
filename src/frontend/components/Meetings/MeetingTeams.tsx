'use client';

import { useEffect, useRef, useState } from 'react';
import { Alert, Box, CircularProgress, Stack } from '@mui/material';
import { TeamHeader } from '@/frontend/components/Chat/UltrateamCard';
import { ChatMarkdownContent } from '@/frontend/components/Chat/ChatMarkdown';
import Field from '@/frontend/components/ui/Field';
import MainButton from '@/frontend/components/ui/MainButton';
import QuietButton from '@/frontend/components/ui/QuietButton';
import Sheet from '@/frontend/components/ui/Sheet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { meetingsService } from '@/frontend/services/meetings';
import type { MeetingRecord } from '@/shared/types/meeting';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { SMALL_TEAM } from './smallTeam';

const REFRESH_MS = 3_000;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface MeetingTeamsProps {
  meeting: Pick<MeetingRecord, 'id' | 'teamIds' | 'status' | 'lastEventSeq'>;
  /** The teams moved on: one started, changed its state or has its result. Messages inside a team do not count. */
  onProgress?: () => void;
  /** A team the person has just started here: once it is drawn, it is brought into view. */
  revealTeam?: string;
}

/** The Ultrateams working for one meeting or second opinion, with their result and pause, stop and open. */
export default function MeetingTeams(props: MeetingTeamsProps) {
  return <TeamsOfMeeting key={props.meeting.id} {...props} />;
}

function TeamsOfMeeting({ meeting, onProgress, revealTeam }: MeetingTeamsProps) {
  const { t } = useI18n();
  const [teams, setTeams] = useState<UltrateamView[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const mark = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const attached = meeting.teamIds?.join('|') ?? '';
  const running = meeting.status === 'running';
  // Stop pauses the teams and continuing resumes them, so each start and end of the meeting is a reason to look again.
  const phase = running ? 'running' : `${meeting.status}:${meeting.lastEventSeq}`;

  const { readNow, readWhenIdle } = useFreshRead(
    () => meetingsService.listTeams(meeting.id),
    (items) => {
      setTeams(items);
      setProblem(null);
      const next = items.map((team) => `${team.teamId}:${team.status}:${team.result ? 1 : 0}`).join('|');
      if (mark.current !== null && mark.current !== next) onProgress?.();
      mark.current = next;
    },
    (error) => setProblem(errorText(error)),
  );

  useEffect(() => { if (attached) void readNow(); }, [attached, phase, readNow]);

  const drawn = teams.some((team) => team.teamId === revealTeam);
  useEffect(() => {
    if (!drawn) return;
    const cards = [...box.current?.querySelectorAll<HTMLElement>('[data-ultrateam]') ?? []];
    cards.find((card) => card.dataset.ultrateam === revealTeam)?.scrollIntoView({ block: 'nearest' });
  }, [drawn, revealTeam]);

  // The meeting runs again a moment before its teams do, so a paused team is followed for as long as the meeting runs.
  const busy = Boolean(attached) && (running || Boolean(problem) || teams.some((team) => team.status === 'working'));
  useInterval(() => { if (document.visibilityState === 'visible') readWhenIdle(); }, busy ? REFRESH_MS : null);

  if (!attached) return null;
  return (
    <Box ref={box}>
      {problem && <Alert severity="warning" sx={{ mb: 1 }}>{t('ultrateam.card.readFailed', { error: problem })}</Alert>}
      {teams.map((team) => (
        <TeamHeader key={team.teamId} team={team} onChanged={() => { void readNow(); }}>
          {team.result && <Box sx={{ mt: 0.5, overflowWrap: 'anywhere' }}><ChatMarkdownContent>{team.result}</ChatMarkdownContent></Box>}
        </TeamHeader>
      ))}
    </Box>
  );
}

interface CommissionTeamDialogProps {
  open: boolean;
  meeting: Pick<MeetingRecord, 'id' | 'title'>;
  /** The goal the field starts with. */
  suggestedGoal: string;
  onClose: () => void;
  onStarted: (teamId: string) => void;
}

export function CommissionTeamDialog({ open, onClose, ...form }: CommissionTeamDialogProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open={open} title={t('meetings.team.commission')} onClose={() => { if (!busy) onClose(); }}>
      {open && <CommissionTeamForm {...form} busy={busy} setBusy={setBusy} onClose={onClose} />}
    </Sheet>
  );
}

function CommissionTeamForm({ meeting, suggestedGoal, busy, setBusy, onClose, onStarted }: Omit<CommissionTeamDialogProps, 'open'> & {
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [goal, setGoal] = useState(suggestedGoal);
  const [failure, setFailure] = useState<string | null>(null);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !goal.trim()) return;
    setBusy(true);
    setFailure(null);
    try {
      const { teamId } = await meetingsService.commissionTeam(meeting.id, {
        goal: goal.trim(),
        title: t('meetings.team.defaultTitle', { title: meeting.title.slice(0, 50) }),
        members: [...SMALL_TEAM],
      });
      onStarted(teamId);
      onClose();
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack component="form" spacing={2} onSubmit={start}>
      <Field autoFocus multiline minRows={2} label={t('meetings.team.goalLabel')} value={goal} onChange={(event) => setGoal(event.target.value)} disabled={busy} />
      {failure && <Alert severity="error">{t('chat.remote.failed', { error: failure })}</Alert>}
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <QuietButton onClick={onClose} disabled={busy}>{t('common.cancel')}</QuietButton>
        <MainButton type="submit" disabled={busy || !goal.trim()} startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}>{t('meetings.team.commission')}</MainButton>
      </Stack>
    </Stack>
  );
}
