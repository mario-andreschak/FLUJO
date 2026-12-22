"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { createLogger } from '@/utils/logger';
import PageHeader from '@/frontend/components/shared/PageHeader';
import MeetingList from './MeetingList';
import MeetingView from './MeetingView';
import MeetingWizard from './MeetingWizard';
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

function initialMeetingId(): string | null {
  if (typeof window === 'undefined') return null;
  return new URL(window.location.href).searchParams.get('meeting');
}

function mergeEvents(current: MeetingEvent[], incoming: MeetingEvent[]): MeetingEvent[] {
  const byId = new Map(current.map((event) => [event.eventId, event]));
  for (const event of incoming) byId.set(event.eventId, event);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export default function MeetingsManager() {
  const { t } = useI18n();
  const [launchIntent] = useState<CreateMeetingInput | null>(() => (
    typeof window === 'undefined'
      ? null
      : parseMeetingLaunchIntent(new URL(window.location.href).search)
  ));
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(initialMeetingId);
  const [detail, setDetail] = useState<MeetingDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(Boolean(initialMeetingId()));
  const [wizardOpen, setWizardOpen] = useState(Boolean(launchIntent));
  const [wizardSeed, setWizardSeed] = useState<CreateMeetingInput | null>(launchIntent);
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(selectedId);
  const selectionGenerationRef = useRef(0);
  const foregroundDetailGenerationRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => () => {
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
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
      setError(null);
    })
    .catch((loadError) => {
      log.warn('Failed to load meetings', loadError);
      setError(loadError instanceof Error ? loadError.message : t('meetings.error.load'));
    })
    .finally(() => setListLoading(false)), [t]);

  const loadList = useCallback(() => {
    setListLoading(true);
    return fetchList();
  }, [fetchList]);

  /** `foreground` ends the loading state that choosing a meeting started. */
  const loadDetail = useCallback((id: string, foreground = false) => {
    const selectionGeneration = selectionGenerationRef.current;
    const foregroundGeneration = foreground
      ? ++foregroundDetailGenerationRef.current
      : foregroundDetailGenerationRef.current;
    let controller: AbortController | null = null;
    if (foreground) {
      detailAbortRef.current?.abort();
      controller = new AbortController();
      detailAbortRef.current = controller;
    }
    const isStale = () => (
      Boolean(controller?.signal.aborted)
      || selectionGenerationRef.current !== selectionGeneration
      || selectedIdRef.current !== id
    );
    return meetingsService.get(id, controller ? { signal: controller.signal } : undefined)
      .then((next) => {
        if (isStale()) return;
        setDetail((current) => ({
          meeting: next.meeting,
          events: mergeEvents(current?.meeting.id === id ? current.events : [], next.events),
        }));
        setError(null);
      })
      .catch((loadError) => {
        if (isStale() || (loadError instanceof DOMException && loadError.name === 'AbortError')) {
          return;
        }
        log.warn('Failed to load meeting', { id, loadError });
        setError(loadError instanceof Error ? loadError.message : t('meetings.error.loadOne'));
      })
      .finally(() => {
        if (controller && detailAbortRef.current === controller) {
          detailAbortRef.current = null;
        }
        if (
          foreground
          && !isStale()
          && foregroundDetailGenerationRef.current === foregroundGeneration
        ) {
          setDetailLoading(false);
        }
      });
  }, [t]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  // A burst of live events reloads the meeting once.
  const refreshDetailSoon = useDebouncedCallback((id: string) => void loadDetail(id), 220);

  useResetOnChange(selectedId, (id) => {
    if (!id) setDetail(null);
    setDetailLoading(Boolean(id));
    setBusy(false);
  });
  useEffect(() => {
    if (selectedId) void loadDetail(selectedId, true);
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
    if (selectedIdRef.current !== id) {
      selectionGenerationRef.current += 1;
      foregroundDetailGenerationRef.current += 1;
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
      refreshDetailSoon.cancel();
    }
    selectedIdRef.current = id;
    setSelectedId(id);
    setBusy(false);
    setError(null);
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
      const createdGeneration = selectionGenerationRef.current;
      setDetail({ meeting: created, events: [] });
      try {
        const started = await meetingsService.start(created.id);
        if (selectionGenerationRef.current === createdGeneration && selectedIdRef.current === created.id) {
          setDetail((current) => ({
            meeting: started,
            events: current?.meeting.id === created.id ? current.events : [],
          }));
          await loadDetail(created.id);
        }
      } catch (startError) {
        if (selectionGenerationRef.current === createdGeneration && selectedIdRef.current === created.id) {
          setError(startError instanceof Error ? startError.message : t('meetings.error.start'));
        }
      }
      await loadList();
    } catch (createError) {
      setWizardError(createError instanceof Error ? createError.message : t('meetings.error.create'));
    } finally {
      setSubmitting(false);
    }
  };

  const runContinuation = async (steeringPrompt?: string) => {
    if (!selectedId || !selectedMeeting) return;
    const targetId = selectedId;
    const generation = selectionGenerationRef.current;
    setBusy(true);
    try {
      const resumed = await meetingsService.resume(targetId, steeringPrompt?.trim() || undefined);
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setDetail((current) => current?.meeting.id === targetId
          ? { ...current, meeting: resumed }
          : { meeting: resumed, events: [] });
        await loadDetail(targetId);
      }
      await loadList();
    } finally {
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setBusy(false);
      }
    }
  };

  const continueMeeting = async () => {
    const targetId = selectedId;
    const generation = selectionGenerationRef.current;
    try {
      await runContinuation();
    } catch (continueError) {
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setError(continueError instanceof Error ? continueError.message : t('meetings.error.create'));
      }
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
        behaviorSlotKey,
        behaviorName,
        role,
      }) => ({ id, name, flowId, personaId, behaviorSlotKey, behaviorName, role })),
      moderatorParticipantId: selectedMeeting.moderatorParticipantId,
      policy: { ...selectedMeeting.policy },
    });
    setWizardError(null);
    setWizardOpen(true);
  };

  const addPrivateNote = async (content: string) => {
    if (!selectedId) return;
    const targetId = selectedId;
    const generation = selectionGenerationRef.current;
    const event = await meetingsService.addPrivateNote(targetId, content);
    if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
      setDetail((current) => current?.meeting.id === targetId ? { ...current, events: mergeEvents(current.events, [event]) } : current);
    }
  };

  const steerMeeting = async (content: string) => {
    if (!selectedId || !selectedMeeting) return;
    const targetId = selectedId;
    const generation = selectionGenerationRef.current;
    if (['completed', 'cancelled', 'error'].includes(selectedMeeting.status)) {
      try {
        await runContinuation(content);
      } catch (continueError) {
        const message = continueError instanceof Error ? continueError.message : t('meetings.error.create');
        if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
          setError(message);
        }
        throw continueError instanceof Error ? continueError : new Error(message);
      }
      return;
    }
    const event = await meetingsService.steer(targetId, content);
    if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
      setDetail((current) => current?.meeting.id === targetId ? { ...current, events: mergeEvents(current.events, [event]) } : current);
    }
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
    const targetId = selectedId;
    const generation = selectionGenerationRef.current;
    setBusy(true);
    try {
      const meeting = await meetingsService.start(targetId);
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setDetail((current) => current?.meeting.id === targetId ? { ...current, meeting } : { meeting, events: [] });
        await loadDetail(targetId);
      }
      await loadList();
    } catch (startError) {
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setError(startError instanceof Error ? startError.message : t('meetings.error.start'));
      }
    } finally {
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setBusy(false);
      }
    }
  };

  const stopMeeting = async () => {
    if (!selectedId) return;
    const targetId = selectedId;
    const generation = selectionGenerationRef.current;
    setBusy(true);
    try {
      const meeting = await meetingsService.cancel(targetId);
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setDetail((current) => current?.meeting.id === targetId ? { ...current, meeting } : { meeting, events: [] });
        await loadDetail(targetId);
      }
      await loadList();
    } catch (stopError) {
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setError(stopError instanceof Error ? stopError.message : t('meetings.error.stop'));
      }
    } finally {
      if (selectionGenerationRef.current === generation && selectedIdRef.current === targetId) {
        setBusy(false);
      }
    }
  };

  const selectedMeeting: MeetingRecord | null = detail?.meeting.id === selectedId ? detail.meeting : null;

  return (
    <Box sx={{ minHeight: 'calc(100vh - var(--app-bar-height))' }}>
      <PageHeader
        icon={GroupsRounded}
        eyebrowKey="meetings.eyebrow"
        title={selectedMeeting?.title ?? t('meetings.title')}
        description={selectedMeeting ? t('meetings.detailDescription') : t('meetings.description')}
        badge={<Chip size="small" color="warning" variant="outlined" label={t('meetings.experimental')} />}
        actions={(
          <>
            {!selectedId && error && (
              <Button variant="outlined" startIcon={<ActionIcon.Retry />} onClick={() => void loadList()}>{t('common.tryAgain')}</Button>
            )}
            <Button variant="contained" startIcon={<AddRounded />} onClick={() => { setWizardSeed(null); setWizardError(null); setWizardOpen(true); }}>
              {t('meetings.new')}
            </Button>
          </>
        )}
      />

      <Box component="main" sx={{ width: '100%', maxWidth: 1440, mx: 'auto', px: { xs: 2, sm: 3, lg: 4 }, py: { xs: 2.5, sm: 3.5 } }}>
        {!selectedId && error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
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
              busy={busy}
              error={error}
              onBack={() => selectMeeting(null)}
              onStart={startMeeting}
              onStop={stopMeeting}
              onContinue={continueMeeting}
              onFollowup={openFollowup}
              onPrivateNote={addPrivateNote}
              onSteer={steerMeeting}
              onCreateLog={createMeetingLog}
            />
          ) : (
            <Alert
              severity="error"
              action={<Button color="inherit" onClick={() => selectMeeting(null)}>{t('meetings.back')}</Button>}
            >
              {error ?? t('meetings.error.notFound')}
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
