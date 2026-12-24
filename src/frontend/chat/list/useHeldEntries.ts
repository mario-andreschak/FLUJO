import { useMemo, useState } from 'react';
import { useDebouncedCallback } from '@/frontend/hooks/timing';
import { heldEntries, type ListEntry } from './listEntries';

/** A mouse that was not moved for so long has no hand on it. */
const HAND_IS_AWAY_MS = 10_000;

/** Whether the person is about to click in this place. `letGo` ends it, for example after the click did something. */
export function usePointerIsHere() {
  const [isHere, setIsHere] = useState(false);
  const leaveLater = useDebouncedCallback(() => setIsHere(false), HAND_IS_AWAY_MS);
  return useMemo(() => {
    const stay = () => {
      setIsHere(true);
      leaveLater();
    };
    const letGo = () => {
      leaveLater.cancel();
      setIsHere(false);
    };
    return {
      isHere,
      letGo,
      handlers: { onPointerMove: stay, onPointerDown: stay, onWheel: stay, onPointerLeave: letGo },
    };
  }, [isHere, leaveLater]);
}

/** The newest entries, or while `held` the ones that were shown. `of` names the list: another one shows at once. */
export function useHeldEntries(newest: readonly ListEntry[], held: boolean, of: unknown): readonly ListEntry[] {
  const [kept, setKept] = useState({ entries: newest, of });
  const shown = useMemo(
    () => held && kept.of === of ? heldEntries(kept.entries, newest) : newest,
    [held, kept, newest, of],
  );
  if (shown !== kept.entries || of !== kept.of) setKept({ entries: shown, of });
  return shown;
}
