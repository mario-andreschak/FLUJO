'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useDebouncedCallback } from '@/frontend/hooks/timing';

/** Long enough that a sentence is one change and not twenty. */
const PAUSE_IN_TYPING = 1200;

/**
 * A field that saves by itself when the person pauses, leaves it or closes the sheet. The words stay as they were typed
 * until the person leaves, and longer when they could not be saved.
 */
export function useTyping({ value, isRight = () => true, onSave }: {
  value: string;
  /** What is not right stays in the field and is not saved. */
  isRight?: (text: string) => boolean;
  /** Resolves with whether the value is this now. */
  onSave: (text: string) => Promise<boolean>;
}) {
  const [typed, setTyped] = useState<string>();
  const [isRefused, setIsRefused] = useState(false);
  const isWriting = useRef(false);
  const lastSaved = useRef<string>(undefined);

  const save = useDebouncedCallback(async (text: string) => {
    const isSaved = await onSave(text);
    setIsRefused(!isSaved);
    lastSaved.current = isSaved ? text : undefined;
    if (isSaved && !isWriting.current) setTyped(now => now === text ? undefined : now);
  }, PAUSE_IN_TYPING);
  useLayoutEffect(() => save.flush, [save]);

  return {
    text: typed ?? value,
    isRefused,
    type(text: string) {
      isWriting.current = true;
      setTyped(text);
      if (isRight(text)) save(text);
      else save.cancel();
    },
    leave() {
      isWriting.current = false;
      if (typed !== undefined && typed === lastSaved.current) setTyped(undefined);
      else if (typed !== undefined && isRight(typed)) save(typed);
      save.flush();
    },
  };
}
