import { useState } from 'react';
import { storePerWorkspace, useChangesStore } from '@/frontend/hooks/useChangesStore';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { modelService } from '@/frontend/services/model';
import { ModelsStore } from './modelsStore';

const storeOfWorkspace = storePerWorkspace(() => new ModelsStore(modelService));

/** The AI models, and changes that save themselves. */
export function useModels() {
  const [store] = useState(storeOfWorkspace);
  const { view: { items: models, ...view }, change } = useChangesStore(store);
  useUpToDate(['models'], store.load);
  return { models, ...view, load: store.load, save: store.flush, change, saveTogether: store.saveTogether, forgetGone: store.forgetGone };
}
