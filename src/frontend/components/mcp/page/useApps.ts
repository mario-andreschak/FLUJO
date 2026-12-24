import { useState, useSyncExternalStore } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { mcpService } from '@/frontend/services/mcp';
import { AppsStore } from './appsStore';

const AGAIN_MS = 5_000;

/** The apps and how they are doing, as FLUJO says it. */
export function useApps() {
  const [store] = useState(() => new AppsStore(mcpService));
  const view = useSyncExternalStore(store.subscribe, store.getView, store.getView);

  useUpToDate(['servers'], store.refresh);
  useInterval(store.flush, Object.values(view.problems).some(({ refused }) => !refused) ? AGAIN_MS : null);

  return { ...view, load: store.load, look: store.look, save: store.flush, change: store.change, changeNow: store.changeNow, restart: store.restart };
}
