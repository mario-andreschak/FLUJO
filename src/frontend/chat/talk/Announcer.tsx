'use client';

import { memo, useEffect, useState } from 'react';
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun } from '@/shared/types/chatPage';
import { ANNOUNCE_EVERY, createAnnouncements } from './announcements';
import { textOf } from './messageContent';

interface AnnouncerProps {
  /** What the AI wrote in the turn that goes on, or went on last. Missing while the end of the talk is not loaded. */
  written?: readonly FlujoChatMessage[];
  open?: FlujoChatMessage;
  endedAt: number;
  state: 'working' | 'waiting' | 'stopping' | 'retry' | 'done' | NonNullable<ChatRun['waitsFor']>;
  app?: string;
  name?: string;
  /** What keeps it from going on, where the state alone does not say enough. */
  why?: string;
}

/** Says for screen readers what a person sees happen: a new state at once, text in finished sentences now and then. */
export const Announcer = memo(function Announcer({ written, open, endedAt, state, app = '', name = '', why }: AnnouncerProps) {
  const { t } = useI18n();
  const [announcements] = useState(createAnnouncements);
  const [firstState] = useState(state);
  const [hasChanged, setChanged] = useState(false);
  const [words, setWords] = useState('');
  if (state !== firstState && !hasChanged) setChanged(true);
  const [wasStopped, setWasStopped] = useState(false);
  const isStopped = state === 'stopping' || (state === 'done' && wasStopped);
  if (isStopped !== wasStopped) setWasStopped(isStopped);

  useEffect(() => {
    announcements.take(written && [
      ...written.map(message => ({ id: message.id, text: textOf(message), at: message.timestamp, isFinished: true })),
      ...(open ? [{ id: open.id, text: textOf(open), at: open.timestamp, isFinished: false }] : []),
    ], endedAt);
  }, [announcements, written, open, endedAt]);

  useInterval(() => {
    if (announcements.hasNews()) setWords(announcements.next());
  }, ANNOUNCE_EVERY);

  return (
    <div style={visuallyHidden}>
      <p role="status">{hasChanged && (why ?? t(`chat.talk.state.${state === 'done' && wasStopped ? 'stopped' : state}`, { app, name }))}</p>
      <p role="log" aria-live="polite">{words}</p>
    </div>
  );
});
