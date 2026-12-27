import { useState } from 'react';
import { storePerWorkspace } from '@/frontend/hooks/useChangesStore';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import type { ValuePlace, ValueRow } from '@/frontend/components/shared/values/valuesInRows';

const PLACES: readonly ValuePlace[] = ['env', 'headers'];
export const draftIdOf = (app: string, place: ValuePlace) => `${app}:${place}`;

const draftsOfWorkspace = storePerWorkspace(() => {
  const drafts = new Map<string, readonly ValueRow[]>();
  let stopWarning: (() => void) | undefined;
  const updateWarning = () => {
    if (drafts.size > 0) stopWarning ??= warnBeforeLeaving();
    else { stopWarning?.(); stopWarning = undefined; }
  };
  return {
    get: (id: string) => drafts.get(id),
    set: (id: string, rows: readonly ValueRow[] | undefined) => {
      if (rows) drafts.set(id, rows);
      else drafts.delete(id);
      updateWarning();
    },
    rename: (from: string, to: string) => {
      for (const place of from === to ? [] : PLACES) {
        const draft = drafts.get(draftIdOf(from, place));
        if (!draft) continue;
        drafts.delete(draftIdOf(from, place));
        drafts.set(draftIdOf(to, place), draft);
      }
    },
    forget: (app: string) => {
      for (const place of PLACES) drafts.delete(draftIdOf(app, place));
      updateWarning();
    },
  };
});

export function useAppValueDrafts() {
  const [store] = useState(draftsOfWorkspace);
  return store;
}
