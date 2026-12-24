import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useDebouncedCallback, useInterval } from '@/frontend/hooks/timing';
import { modelService } from '@/frontend/services/model';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { ModelChanges } from '@/shared/types/model/changes';
import { ModelsStore } from './modelsStore';

/** A person who types is done after this pause. */
const TYPING_MS = 500;
/** How long until the list is asked for again after it could not be read. */
const AGAIN_MS = 5_000;

const stores = new Map<string, ModelsStore>();

/** One for each workspace, so changes that wait for FLUJO go on after the page is left. */
function storeOfWorkspace(): ModelsStore {
  const workspace = getSelectedWorkspace();
  const store = stores.get(workspace) ?? new ModelsStore(modelService);
  stores.set(workspace, store);
  return store;
}

/** The AI models, and changes that save themselves after a pause or when the page is left. */
export function useModels() {
  const [store] = useState(storeOfWorkspace);
  const view = useSyncExternalStore(store.subscribe, store.getView, store.getView);
  const saveSoon = useDebouncedCallback(store.flush, TYPING_MS);

  useEffect(() => {
    void store.load();
    const save = () => { void store.flush(); };
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [store]);
  useInterval(store.load, view.loadFailed ? AGAIN_MS : null);

  const change = useCallback((id: string, changes: ModelChanges) => {
    store.change(id, changes);
    saveSoon();
  }, [store, saveSoon]);

  return { ...view, load: store.load, save: store.flush, change, saveTogether: store.saveTogether, forgetGone: store.forgetGone };
}
