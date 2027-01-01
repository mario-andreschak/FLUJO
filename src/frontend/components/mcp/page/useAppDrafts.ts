import { useState } from 'react';
import type { ValuePlace, ValueRow } from '@/frontend/components/shared/values/valuesInRows';
import { storePerWorkspace } from '@/frontend/hooks/useChangesStore';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import type { ConnectionDraft } from './connectionDraft';

/** What a person typed and did not save yet: the values of an app, and how it is reached. */
type AppDrafts = Partial<Record<ValuePlace, readonly ValueRow[]> & { connection: ConnectionDraft }>;

const draftsOfWorkspace = storePerWorkspace(() => {
  const drafts = new Map<string, AppDrafts>();
  let stopWarning: (() => void) | undefined;
  const keep = (app: string, kept: AppDrafts) => {
    if (Object.values(kept).some(draft => draft !== undefined)) drafts.set(app, kept);
    else drafts.delete(app);
    if (drafts.size > 0) stopWarning ??= warnBeforeLeaving();
    else { stopWarning?.(); stopWarning = undefined; }
  };
  return {
    get: <Part extends keyof AppDrafts>(app: string, part: Part): AppDrafts[Part] => drafts.get(app)?.[part],
    set: (app: string, changed: AppDrafts) => keep(app, { ...drafts.get(app), ...changed }),
    rename: (from: string, to: string) => {
      const draft = drafts.get(from);
      if (from === to || !draft) return;
      drafts.delete(from);
      keep(to, draft);
    },
    forget: (app: string) => keep(app, {}),
  };
});

export function useAppDrafts() {
  const [store] = useState(draftsOfWorkspace);
  return store;
}
