import { useState } from 'react';
import { storePerWorkspace } from '@/frontend/hooks/useChangesStore';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import type { ValueRow } from '@/frontend/components/shared/values/valuesInRows';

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
    move: (from: string, to: string) => {
      const draft = drafts.get(from);
      if (!draft || from === to) return;
      drafts.delete(from);
      drafts.set(to, draft);
    },
  };
});

export function useAppValueDrafts() {
  const [store] = useState(draftsOfWorkspace);
  return store;
}
