'use client';

import { memo, useEffect, useState } from 'react';
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { ANNOUNCE_EVERY, createAnnouncements } from './announcements';
import { textOf } from './messageContent';

interface AnnouncerProps {
  /** What the AI wrote in the turn that goes on, or went on last. */
  written: readonly FlujoChatMessage[];
  open?: FlujoChatMessage;
  state: 'working' | 'waiting' | 'stopping' | 'retry' | 'done';
}

/** Says for screen readers what a person sees happen: a new state at once, text in finished sentences now and then. */
export const Announcer = memo(function Announcer({ written, open, state }: AnnouncerProps) {
  const { t } = useI18n();
  const [announcements] = useState(createAnnouncements);
  const [firstState] = useState(state);
  const [hasChanged, setChanged] = useState(false);
  const [words, setWords] = useState('');
  if (state !== firstState && !hasChanged) setChanged(true);

  useEffect(() => {
    announcements.take([
      ...written.map(message => ({ id: message.id, text: textOf(message), isFinished: true })),
      ...(open ? [{ id: open.id, text: textOf(open), isFinished: false }] : []),
    ]);
  }, [announcements, written, open]);

  useInterval(() => {
    if (announcements.hasNews()) setWords(announcements.next());
  }, ANNOUNCE_EVERY);

  return (
    <div style={visuallyHidden}>
      <p role="status">{hasChanged && t(`chat.talk.state.${state}`)}</p>
      <p role="log" aria-live="polite">{words}</p>
    </div>
  );
});
