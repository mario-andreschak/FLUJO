import { useCallback, useSyncExternalStore } from 'react';
import { storePerWorkspace } from '@/frontend/hooks/useChangesStore';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import { onWorkspaceChanged } from '@/frontend/utils/workspaceSelection';

export type Drafts<Draft> = Readonly<Record<string, Draft | undefined>>;
export type DraftUpdate<Draft> = Draft | undefined | ((before: Draft | undefined) => Draft | undefined);

export interface DraftStoreOptions<Draft> {
  isFilled?: (draft: Draft) => boolean;
  warn?: boolean;
}

/** Values as typed and not saved yet, per workspace in the memory of this window only. */
export function createDraftStore<Draft>({ isFilled = () => true, warn = true }: DraftStoreOptions<Draft> = {}) {
  const storeOfWorkspace = storePerWorkspace(() => {
    let drafts: Drafts<Draft> = {};
    const listeners = new Set<() => void>();
    let stopWarning: (() => void) | undefined;
    const setWarning = (needed: boolean) => {
      if (warn && needed) stopWarning ??= warnBeforeLeaving();
      else { stopWarning?.(); stopWarning = undefined; }
    };
    return {
      get: () => drafts,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      set: (id: string, next: DraftUpdate<Draft>) => {
        const resolved = typeof next === 'function'
          ? (next as (before: Draft | undefined) => Draft | undefined)(drafts[id])
          : next;
        const kept = resolved !== undefined && isFilled(resolved) ? resolved : undefined;
        if (Object.is(drafts[id], kept)) return;
        const copy = { ...drafts };
        if (kept === undefined) delete copy[id];
        else copy[id] = kept;
        drafts = copy;
        setWarning(Object.keys(drafts).length > 0);
        listeners.forEach(listener => listener());
      },
      clear: () => {
        if (Object.keys(drafts).length === 0) {
          setWarning(false);
          return;
        }
        drafts = {};
        setWarning(false);
        listeners.forEach(listener => listener());
      },
      dispose: () => {
        drafts = {};
        setWarning(false);
      },
    };
  }, store => store.dispose());

  function useDrafts() {
    const subscribe = useCallback((listener: () => void) => {
      const unsubStore = storeOfWorkspace().subscribe(listener);
      const unsubWorkspace = onWorkspaceChanged(listener);
      return () => { unsubStore(); unsubWorkspace(); };
    }, []);
    const get = useCallback(() => storeOfWorkspace().get(), []);
    const setDraft = useCallback((id: string, next: DraftUpdate<Draft>) => storeOfWorkspace().set(id, next), []);
    return { drafts: useSyncExternalStore(subscribe, get, get), setDraft };
  }

  function useDraft(id: string): [Draft | undefined, (next: DraftUpdate<Draft>) => void] {
    const { drafts, setDraft } = useDrafts();
    const set = useCallback((next: DraftUpdate<Draft>) => setDraft(id, next), [id, setDraft]);
    return [drafts[id], set];
  }

  return { useDrafts, useDraft, getStore: storeOfWorkspace };
}
