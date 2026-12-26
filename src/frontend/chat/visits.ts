import { useEffect, useState } from 'react';
import { useIsPersonHere } from '@/frontend/hooks/personHere';
import { everyFew } from '@/frontend/hooks/timing';
import { readWorkspaceUiPreference, writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { serverNow } from '@/frontend/services/serverClock';

/** The time between the last visit and this one. */
export interface Away {
  from: number;
  to: number;
}

interface Visits {
  hereAt: number;
  away?: Away;
}

const VISITS = 'flujo-ui:visits';
/** Somebody who comes back within this time is still on the same visit. */
const SAME_VISIT_MS = 30 * 60_000;
/** FLUJO may be gone without a word, and then this note is all that says when the person was here. */
const NOTE_EVERY_MS = 60_000;

function noteVisit(): Away | undefined {
  const now = serverNow();
  const before = readWorkspaceUiPreference<Visits | null>(VISITS, null);
  const away = before && now - before.hereAt > SAME_VISIT_MS ? { from: before.hereAt, to: now } : before?.away;
  writeWorkspaceUiPreference<Visits>(VISITS, { hereAt: now, ...(away ? { away } : {}) });
  return away;
}

/** Notes when the person is here, on every page, and says how long they were away before. Nothing on a first visit. */
export function useAway(): Away | undefined {
  const isHere = useIsPersonHere();
  const [away, setAway] = useState<Away>();
  useEffect(() => {
    if (!isHere) return undefined;
    const note = () => setAway(now => {
      const next = noteVisit();
      return next?.from === now?.from ? now : next;
    });
    note();
    const stop = everyFew(note, NOTE_EVERY_MS);
    return () => {
      stop();
      note();
    };
  }, [isHere]);
  return away;
}
