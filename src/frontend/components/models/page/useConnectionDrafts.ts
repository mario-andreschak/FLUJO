import { useState, useSyncExternalStore } from 'react';
import { storePerWorkspace } from '@/frontend/hooks/useChangesStore';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { ModelChanges } from '@/shared/types/model/changes';
import type { ConnectionDraft } from './connectionDraft';

type Drafts = Readonly<Record<string, ConnectionDraft | undefined>>;

/** Connections as typed and not saved yet. They outlive the page, in the memory of this window only, so the browser asks before it closes. */
const draftsOfWorkspace = storePerWorkspace(() => {
  let drafts: Drafts = {};
  const listeners = new Set<() => void>();
  let stopWarning: (() => void) | undefined;
  return {
    get: () => drafts,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set: (id: string, draft: ConnectionDraft | undefined) => {
      drafts = { ...drafts, [id]: draft };
      const isAnyLeft = Object.values(drafts).some(Boolean);
      if (isAnyLeft) stopWarning ??= warnBeforeLeaving();
      else { stopWarning?.(); stopWarning = undefined; }
      listeners.forEach(listener => listener());
    },
  };
});

export function useConnectionDrafts() {
  const [store] = useState(draftsOfWorkspace);
  return { drafts: useSyncExternalStore(store.subscribe, store.get, store.get), setDraft: store.set };
}

export const hasTypedKey = ({ ApiKey }: ModelChanges): boolean => Boolean(ApiKey?.trim()) && ApiKey !== MASKED_API_KEY;
