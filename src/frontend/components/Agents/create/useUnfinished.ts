import { useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useDebouncedCallback, useInterval } from '@/frontend/hooks/timing';
import { PersonasApiError, personasService } from '@/frontend/services/personas';
import type { PersonaCreationDraft, PersonaCreationDraftPayload } from '@/shared/types/enduringAgent';

const SAVE_MS = 800;
const AGAIN_MS = 5_000;

interface Unfinished {
  id: string;
  payload: PersonaCreationDraftPayload;
}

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
  const revisions = useRef(new Map<string, number>());
  const queue = useRef<Promise<void>>(Promise.resolve());

  const write = ({ id, payload }: Unfinished, revision: number | undefined) => (
    revision === undefined ? personasService.createDraft({ id, payload }) : personasService.updateDraft(id, { expectedRevision: revision, payload })
  );
  const save = (unfinished: Unfinished) => {
    queue.current = queue.current.then(async () => {
      try {
        const saved = await write(unfinished, revisions.current.get(unfinished.id)).catch(async (error: unknown) => {
          if (!(error instanceof PersonasApiError) || error.status !== 409) throw error;
          return write(unfinished, (await personasService.getDraft(unfinished.id)).revision);
        });
        revisions.current.set(unfinished.id, saved.revision);
        setSaved(true);
      } catch {
        setSaved(false);
      }
    });
  };
  const saveSoon = useDebouncedCallback(save, SAVE_MS);
  useInterval(() => { if (now) save(now); }, isSaved ? null : AGAIN_MS);

  return {
    now,
    isSaved,
    begin: (roleVersionId?: string) => setNow(blank(roleVersionId)),
    goOn: ({ id, payload, revision }: PersonaCreationDraft) => {
      revisions.current.set(id, revision);
      setNow({ id, payload });
    },
    change: (changes: Partial<PersonaCreationDraftPayload>) => {
      if (!now) return;
      const next = { ...now, payload: { ...now.payload, ...changes } };
      setNow(next);
      saveSoon(next);
    },
    /** Lets go of it. What was typed a moment ago is saved first. */
    leave: () => {
      saveSoon.flush();
      setNow(undefined);
      setSaved(true);
    },
    /** It is an agent now, so nothing of it stays unfinished. */
    finish: () => {
      if (!now) return;
      const { id } = now;
      saveSoon.cancel();
      setNow(undefined);
      queue.current = queue.current.then(async () => {
        const revision = revisions.current.get(id);
        if (revision !== undefined) await personasService.deleteDraft(id, { expectedRevision: revision }).catch(() => undefined);
      });
    },
  };
}
