import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { storePerWorkspace } from '@/frontend/hooks/useChangesStore';
import { useLatest } from '@/frontend/hooks/useLatest';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { changesOf, problemsOf, type ConnectionDraft } from './connectionDraft';

type Drafts = Readonly<Record<string, ConnectionDraft | undefined>>;

/** Connections as typed and not saved yet. They outlive the page, in the memory of this window only. */
const draftsOfWorkspace = storePerWorkspace(() => {
  let drafts: Drafts = {};
  const listeners = new Set<() => void>();
  return {
    get: () => drafts,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set: (id: string, draft: ConnectionDraft | undefined) => {
      drafts = { ...drafts, [id]: draft };
      listeners.forEach(listener => listener());
    },
  };
});

export function useConnectionDrafts() {
  const [store] = useState(draftsOfWorkspace);
  return { drafts: useSyncExternalStore(store.subscribe, store.get, store.get), setDraft: store.set };
}

/** Saves what is whole when the person leaves the page. The rest stays as typed. */
export function useSavedOnLeaving(models: readonly Model[], save: (id: string, changes: ModelChanges) => Promise<string | undefined>) {
  const { drafts, setDraft } = useConnectionDrafts();
  const now = useLatest({ models, save, drafts });
  const saveWhole = useCallback(() => {
    for (const model of now.current.models) {
      const draft = now.current.drafts[model.id];
      const changes = draft && changesOf(draft, model);
      if (!draft || !changes || !Object.keys(changes).length || problemsOf(draft, model, false).length) continue;
      void now.current.save(model.id, changes).then(problem => { if (problem === undefined) setDraft(model.id, undefined); });
    }
  }, [now, setDraft]);
  useEffect(() => {
    window.addEventListener('pagehide', saveWhole);
    return () => {
      window.removeEventListener('pagehide', saveWhole);
      saveWhole();
    };
  }, [saveWhole]);
}

export const hasTypedKey = ({ ApiKey }: ModelChanges): boolean => Boolean(ApiKey?.trim()) && ApiKey !== MASKED_API_KEY;
