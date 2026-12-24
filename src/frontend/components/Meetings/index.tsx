"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Stack,
  Typography,
} from '@mui/material';
import { AddRounded, GroupsRounded } from '@mui/icons-material';
import type {
  CreateMeetingInput,
  MeetingEvent,
  MeetingRecord,
  MeetingSummary,
} from '@/shared/types/meeting';
import { meetingsService, type MeetingDetailResponse } from '@/frontend/services/meetings';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { createLogger } from '@/utils/logger';
import PageHeader from '@/frontend/components/shared/PageHeader';
import MeetingList from './MeetingList';
import MeetingView from './MeetingView';
import MeetingWizard from './MeetingWizard';
import { meetingTitle } from './meetingWords';
import {
  meetingFollowupSummary,
  meetingLogAttachment,
  meetingLogMarkdown,
} from './meetingTranscriptProjection';
import {
  clearMeetingLaunchIntent,
  parseMeetingLaunchIntent,
} from './meetingLaunchIntent';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useDebouncedCallback } from '@/frontend/hooks/timing';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

const log = createLogger('frontend/components/Meetings');

function mergeEvents(current: MeetingEvent[], incoming: MeetingEvent[]): MeetingEvent[] {
  const byId = new Map(current.map((event) => [event.eventId, event]));
  for (const event of incoming) byId.set(event.eventId, event);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export default function MeetingsManager() {
  return (
    <Suspense fallback={null}>
      <MeetingsPage />
    </Suspense>
  );
}

/** Reads its address from Next: after a click in the app, `window.location` still names the last page while this first renders. */
function MeetingsPage() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const linkedMeetingId = searchParams.get('meeting');
  const [launchIntent] = useState<CreateMeetingInput | null>(() => parseMeetingLaunchIntent(searchParams.toString()));
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(linkedMeetingId);
  const [detail, setDetail] = useState<MeetingDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(Boolean(linkedMeetingId));
  const [wizardOpen, setWizardOpen] = useState(Boolean(launchIntent));
  const [wizardSeed, setWizardSeed] = useState<CreateMeetingInput | null>(launchIntent);
  const [submitting, setSubmitting] = useState(false);
  const [busyMeetingIds, setBusyMeetingIds] = useState<ReadonlySet<string>>(new Set());
  const [streamConnected, setStreamConnected] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [meetingErrors, setMeetingErrors] = useState<{ load?: string | null; change?: string | null }>({});
  const [wizardError, setWizardError] = useState<string | null>(null);
  const openMeetingIdRef = useRef(selectedId);

  /**
   * Every answer about a meeting goes through these two: one that arrives after the person left that meeting is
   * dropped, and so is an older version of the meeting than the one shown.
   */
  const showMeeting = useCallback((meeting: MeetingRecord, events: MeetingEvent[] = []) => {
    if (openMeetingIdRef.current !== meeting.id) return;
    setDetail((current) => {
      if (current?.meeting.id !== meeting.id) return { meeting, events: mergeEvents([], events) };
      return {
        meeting: current.meeting.updatedAt > meeting.updatedAt ? current.meeting : meeting,
        events: mergeEvents(current.events, events),
      };
    });
  }, []);
  const showMeetingError = useCallback((id: string, from: 'load' | 'change', message: string | null) => {
    if (openMeetingIdRef.current === id) setMeetingErrors((current) => ({ ...current, [from]: message }));
  }, []);

  useEffect(() => {
    if (!launchIntent || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    clearMeetingLaunchIntent(url);
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, [launchIntent]);

  /** Fetches the meeting list; the list starts loading, and loadList shows it again. */
  const fetchList = useCallback(() => meetingsService.list()
    .then((items) => {
      setMeetings(items.slice().sort((a, b) => b.updatedAt - a.updatedAt));
      setListError(null);
    })
    .catch((loadError) => {
      log.warn('Failed to load meetings', loadError);
      setListError(loadError instanceof Error ? loadError.message : t('meetings.error.load'));
      return false;
    })
    .finally(() => setListLoading(false)), [t]);

  const loadList = useCallback(() => {
    setListLoading(true);
    return fetchList();
  }, [fetchList]);

  /** `foreground` ends the loading state that choosing a meeting started. */
  const loadDetail = useCallback((id: string, foreground = false) => meetingsService.get(id)
    .then((next) => {
      showMeeting(next.meeting, next.events);
      showMeetingError(id, 'load', null);
    })
    .catch((loadError) => {
      log.warn('Failed to load meeting', { id, loadError });
      showMeetingError(id, 'load', loadError instanceof Error ? loadError.message : t('meetings.error.loadOne'));
      return false;
    })
    .finally(() => {
      if (foreground && openMeetingIdRef.current === id) setDetailLoading(false);
    }), [showMeeting, showMeetingError, t]);

  useUpToDate(['meetings'], fetchList, { apartMs: 5_000 });

  // A burst of live events reloads the meeting once.
  const refreshDetailSoon = useDebouncedCallback((id: string) => void loadDetail(id), 220);

  useResetOnChange(selectedId, (id) => {
    if (!id) setDetail(null);
    setDetailLoading(Boolean(id));
  });
  useUpToDate([], () => selectedId ? loadDetail(selectedId, true) : undefined, { of: selectedId });

  const refreshSelected = useCallback(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [loadDetail, selectedId]);

  const activeStatus = detail?.meeting.id === selectedId
    && detail.meeting.status === 'running';

  // A new live stream (or none) starts disconnected until it opens.
  useResetOnChange(selectedId && activeStatus ? selectedId : null, () => setStreamConnected(false));
  useEffect(() => {
    if (!selectedId || !activeStatus) return;

    const source = meetingsService.subscribe(selectedId, {
      onOpen: () => setStreamConnected(true),
      onError: () => setStreamConnected(false),
      onEvent: (event) => {
        setDetail((current) => current?.meeting.id === selectedId
          ? { ...current, events: mergeEvents(current.events, [event]) }
          : current);
        refreshDetailSoon(selectedId);
      },
    }, detail?.events.at(-1) ? detail.events.at(-1)!.seq + 1 : undefined);

    return () => {
      source.close();
      setStreamConnected(false);
      refreshDetailSoon.cancel();
    };
  }, [activeStatus, refreshDetailSoon, selectedId]);

  const selectMeeting = (id: string | null) => {
    openMeetingIdRef.current = id;
    setSelectedId(id);
    setMeetingErrors({});
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set('meeting', id);
      else url.searchParams.delete('meeting');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  };

  const createMeeting = async (input: CreateMeetingInput) => {
    setSubmitting(true);
    setWizardError(null);
    try {
      const created = await meetingsService.create(input);
      setWizardOpen(false);
      setWizardSeed(null);
      selectMeeting(created.id);
      showMeeting(created);
      try {
        showMeeting(await meetingsService.start(created.id));
        await loadDetail(created.id);
      } catch (startError) {
        showMeetingError(created.id, 'change', startError instanceof Error ? startError.message : t('meetings.error.start'));
      }
      await loadList();
    } catch (createError) {
      setWizardError(createError instanceof Error ? createError.message : t('meetings.error.create'));
    } finally {
      setSubmitting(false);
    }
  };

  /** Asks the server to change a meeting. The meeting is busy meanwhile, also when the person leaves it and comes back. */
  const changeMeeting = async (id: string, change: () => Promise<MeetingRecord>) => {
    setBusyMeetingIds((current) => new Set(current).add(id));
    showMeetingError(id, 'change', null);
    try {
      showMeeting(await change());
      await loadDetail(id);
      await loadList();
    } finally {
      setBusyMeetingIds((current) => new Set([...current].filter((busyId) => busyId !== id)));
    }
  };

  const continueMeeting = async (steeringPrompt?: string) => {
    if (!selectedId || !selectedMeeting) return;
    try {
      await changeMeeting(selectedId, () => meetingsService.resume(selectedId, steeringPrompt?.trim() || undefined));
    } catch (continueError) {
      const message = continueError instanceof Error ? continueError.message : t('meetings.error.create');
      showMeetingError(selectedId, 'change', message);
      throw continueError instanceof Error ? continueError : new Error(message);
    }
  };

  const openFollowup = () => {
    if (!selectedMeeting) return;
    const events = detail?.meeting.id === selectedMeeting.id ? detail.events : [];
    const fullLog = meetingLogAttachment(selectedMeeting, events);
    setWizardSeed({
      title: `Follow-up: ${selectedMeeting.title}`,
      openingPrompt: [
        `Define the next decision or action that follows from “${selectedMeeting.title}”.`,
        '',
        meetingFollowupSummary(selectedMeeting, events),
        '',
        'Original brief:',
        selectedMeeting.openingPrompt,
      ].join('\n'),
      openingMedia: [...(selectedMeeting.openingMedia ?? []), fullLog],
      parentMeetingId: selectedMeeting.id,
      participants: selectedMeeting.participants.map(({
        id,
        name,
        flowId,
        personaId,
        modelId,
        fleet,
        a2a,
        behaviorSlotKey,
        behaviorName,
        role,
      }) => ({ id, name, flowId, personaId, modelId, fleet, a2a, behaviorSlotKey, behaviorName, role })),
      moderatorParticipantId: selectedMeeting.moderatorParticipantId,
      policy: { ...selectedMeeting.policy },
    });
    setWizardError(null);
    setWizardOpen(true);
  };

  const addPrivateNote = async (content: string) => {
    if (!selectedId) return;
    const event = await meetingsService.addPrivateNote(selectedId, content);
    setDetail((current) => current?.meeting.id === selectedId ? { ...current, events: mergeEvents(current.events, [event]) } : current);
  };

  const steerMeeting = async (content: string) => {
    if (!selectedId || !selectedMeeting) return;
    if (['completed', 'cancelled', 'error'].includes(selectedMeeting.status)) {
      await continueMeeting(content);
      return;
    }
    const event = await meetingsService.steer(selectedId, content);
    setDetail((current) => current?.meeting.id === selectedId ? { ...current, events: mergeEvents(current.events, [event]) } : current);
  };

  const createMeetingLog = () => {
    if (!selectedMeeting || typeof window === 'undefined') return;
    const blob = new Blob([meetingLogMarkdown(selectedMeeting, detail?.events ?? [])], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${selectedMeeting.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'meeting'}-log.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const startMeeting = async () => {
    if (!selectedId) return;
    try {
      await changeMeeting(selectedId, () => meetingsService.start(selectedId));
    } catch (startError) {
      showMeetingError(selectedId, 'change', startError instanceof Error ? startError.message : t('meetings.error.start'));
    }
  };

  const stopMeeting = async () => {
    if (!selectedId) return;
    try {
      await changeMeeting(selectedId, () => meetingsService.cancel(selectedId));
    } catch (stopError) {
      showMeetingError(selectedId, 'change', stopError instanceof Error ? stopError.message : t('meetings.error.stop'));
    }
  };

  const selectedMeeting: MeetingRecord | null = detail?.meeting.id === selectedId ? detail.meeting : null;
  const meetingError = meetingErrors.change ?? meetingErrors.load ?? null;

  return (
    <Box sx={{ minHeight: 'calc(100vh - var(--app-bar-height))' }}>
      <PageHeader
        maxWidth={1440}
        icon={GroupsRounded}
        title={selectedMeeting ? meetingTitle(selectedMeeting, t) : t('meetings.title')}
        description={selectedMeeting ? t('meetings.detailDescription') : t('meetings.description')}
        badge={<Chip size="small" color="warning" variant="outlined" label={t('meetings.experimental')} />}
        actions={(
          <>
            {!selectedId && listError && (
              <Button variant="outlined" startIcon={<ActionIcon.Retry />} onClick={() => void loadList()}>{t('common.tryAgain')}</Button>
            )}
            <Button variant="contained" startIcon={<AddRounded />} onClick={() => { setWizardSeed(null); setWizardError(null); setWizardOpen(true); }}>
              {t('meetings.new')}
            </Button>
          </>
        )}
      />

      <Box component="main" sx={{ width: '100%', maxWidth: 1440, mx: 'auto', px: { xs: 2, sm: 3, lg: 4 }, py: { xs: 2.5, sm: 3.5 } }}>
        {!selectedId && listError && <Alert severity="error" sx={{ mb: 2 }}>{listError}</Alert>}
        {selectedId ? (
          detailLoading && !selectedMeeting ? (
            <Stack spacing={1.5} sx={{ alignItems: "center", justifyContent: "center",  minHeight: 430 }}>
              <CircularProgress />
              <Typography color="text.secondary">{t('meetings.detail.loading')}</Typography>
            </Stack>
          ) : selectedMeeting ? (
            <MeetingView
              key={selectedMeeting.id}
              meeting={selectedMeeting}
              events={detail?.events ?? []}
              streamConnected={streamConnected}
              busy={busyMeetingIds.has(selectedMeeting.id)}
              error={meetingError}
              onBack={() => selectMeeting(null)}
              onStart={startMeeting}
              onStop={stopMeeting}
              onContinue={() => void continueMeeting().catch(() => undefined)}
              onFollowup={openFollowup}
              onPrivateNote={addPrivateNote}
              onSteer={steerMeeting}
              onCreateLog={createMeetingLog}
              onRefresh={refreshSelected}
            />
          ) : (
            <Alert
              severity="error"
              action={<Button color="inherit" onClick={() => selectMeeting(null)}>{t('meetings.back')}</Button>}
            >
              {meetingError ?? t('meetings.error.notFound')}
            </Alert>
          )
        ) : (
          <MeetingList meetings={meetings} loading={listLoading} onSelect={selectMeeting} onCreate={() => setWizardOpen(true)} />
        )}
      </Box>

      <MeetingWizard
        open={wizardOpen}
        submitting={submitting}
        error={wizardError}
        initialInput={wizardSeed}
        onClose={() => { setWizardOpen(false); setWizardSeed(null); }}
        onSubmit={createMeeting}
      />
    </Box>
  );
}
