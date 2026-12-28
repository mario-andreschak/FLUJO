import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { ChangesStore, SaveProblem } from '@/frontend/utils/changesStore';
import { getSelectedWorkspace, onWorkspaceTestReset } from '@/frontend/utils/workspaceSelection';
import { useDebouncedCallback } from './timing';

/** A person who types is done after this pause. */
const TYPING_MS = 500;

/** One store for each workspace, so changes that wait for FLUJO go on after the page is left. */
export function storePerWorkspace<Store>(make: () => Store, onReset?: (store: Store) => void): () => Store {
  const stores = new Map<string, Store>();
  onWorkspaceTestReset(() => {
    if (onReset) for (const store of stores.values()) onReset(store);
    stores.clear();
  });
  return () => {
    const workspace = getSelectedWorkspace();
    const store = stores.get(workspace) ?? make();
    stores.set(workspace, store);
    return store;
  };
}

/** What a store shows, and changes that save themselves after a pause or when the page is left. */
export function useChangesStore<Item, Changes extends object, Problem extends SaveProblem, More extends object>(
  store: ChangesStore<Item, Changes, Problem, More>,
) {
  const view = useSyncExternalStore(store.subscribe, store.getView, store.getView);
  const saveSoon = useDebouncedCallback(store.flush, TYPING_MS);

  useEffect(() => {
    const save = () => { void store.flush(); };
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [store]);

  const change = useCallback((id: string, changes: Changes) => {
    store.change(id, changes);
    saveSoon();
  }, [store, saveSoon]);

  return { view, change };
}
