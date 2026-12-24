import { useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useDebouncedCallback, useInterval } from '@/frontend/hooks/timing';
import { personasService } from '@/frontend/services/personas';
import type { PersonaCreationDraft, PersonaCreationDraftPayload } from '@/shared/types/enduringAgent';

const SAVE_MS = 800;
const AGAIN_MS = 5_000;

type Unfinished = Pick<PersonaCreationDraft, 'id' | 'payload'>;

const blank = (roleVersionId = ''): Unfinished => {
  const idempotencyKey = uuidv4();
  return {
    id: `draft_${idempotencyKey.replaceAll('-', '')}`,
    payload: {
      step: 0, name: '', mission: '', avatarUrl: '', roleVersionId, coreFlowRef: '', behaviorFlowRefs: [],
      appRefs: [], appsEdited: false, memories: [], idempotencyKey,
    },
  };
};

/**
 * An agent with memory that somebody makes. What is typed is saved by itself, so it stands in the list until it is
 * finished, and goes on later or on another machine.
 */
export function useUnfinished() {
  const [now, setNow] = useState<Unfinished>();
  const [isSaved, setSaved] = useState(true);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** What this window saved or read last, so that a change made in another window at the same time stays. */
  const known = useRef<PersonaCreationDraftPayload>(undefined);

  const save = ({ id, payload }: Unfinished) => {
    queue.current = queue.current.then(() => personasService.updateDraft(id, { payload, before: known.current })).then(() => {
      known.current = payload;
      setSaved(true);
    }, () => setSaved(false));
  };
  const saveSoon = useDebouncedCallback(save, SAVE_MS);
  useInterval(() => { if (now) save(now); }, isSaved ? null : AGAIN_MS);

  return {
    now,
    isSaved,
    begin: (roleVersionId?: string) => {
      known.current = undefined;
      setNow(blank(roleVersionId));
    },
    goOn: ({ id, payload }: Unfinished) => {
      known.current = payload;
      setNow({ id, payload });
    },
    change: (changes: Partial<PersonaCreationDraftPayload>) => {
      if (!now) return;
      const next = { ...now, payload: { ...now.payload, ...changes } };
      setNow(next);
      saveSoon(next);
    },
    /** Resolves when everything typed so far is saved, or could not be. */
    settle: () => {
      saveSoon.flush();
      return queue.current;
    },
    /** Lets go of it. What was typed a moment ago is saved first. */
    leave: () => {
      saveSoon.flush();
      setNow(undefined);
      setSaved(true);
    },
    /** It is an agent now. FLUJO took it off the unfinished ones when it was made. */
    finish: () => {
      saveSoon.cancel();
      setNow(undefined);
      setSaved(true);
    },
  };
}
