import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useDebouncedCallback, useInterval } from '@/frontend/hooks/timing';
import { modelService } from '@/frontend/services/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { ModelsStore } from './modelsStore';

/** A person who types is done after this pause. */
const TYPING_MS = 500;
/** How long until a save that did not get through is tried again. */
const AGAIN_MS = 5_000;

/** The AI models, and changes that save themselves: after a pause, when the page is left, and again when FLUJO was away. */
export function useModels() {
  const [store] = useState(() => new ModelsStore(modelService));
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
  useInterval(store.flush, Object.values(view.problems).some(({ refused }) => !refused) ? AGAIN_MS : null);
  useInterval(store.load, view.loadFailed ? AGAIN_MS : null);

  const change = useCallback((id: string, changes: ModelChanges) => {
    store.change(id, changes);
    saveSoon();
  }, [store, saveSoon]);

  /** For fields with a Save button. Resolves to what went wrong; then nothing of it is kept. */
  const saveNow = useCallback(async (id: string, changes: ModelChanges): Promise<string | undefined> => {
    await store.flush();
    store.change(id, changes);
    await store.flush();
    const problem = store.getView().problems[id];
    if (problem) store.drop(id);
    return problem?.message;
  }, [store]);

  return { ...view, load: store.load, save: store.flush, change, saveNow };
}
