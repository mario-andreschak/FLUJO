import { useEffect, useState, useSyncExternalStore } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { mcpService } from '@/frontend/services/mcp';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import { AppsStore } from './appsStore';

const AGAIN_MS = 5_000;
const SOON_MS = 2_000;
const NOW_AND_THEN_MS = 15_000;

const isMoving = (statuses: AppStatuses) => Object.values(statuses)
  .some(({ status, countingTools }) => status === 'connecting' || countingTools);

/** The apps and how they are doing. Looks more often while one of them starts. */
export function useApps() {
  const [store] = useState(() => new AppsStore(mcpService));
  const view = useSyncExternalStore(store.subscribe, store.getView, store.getView);

  useEffect(() => {
    void store.load();
    const lookAgain = () => { if (document.visibilityState === 'visible') void store.look(); };
    document.addEventListener('visibilitychange', lookAgain);
    return () => document.removeEventListener('visibilitychange', lookAgain);
  }, [store]);
  useInterval(store.flush, Object.values(view.problems).some(({ refused }) => !refused) ? AGAIN_MS : null);
  useInterval(store.load, view.loadFailed ? AGAIN_MS : null);
  useInterval(() => {
    if (document.visibilityState === 'visible') void store.look();
  }, view.isLoaded ? view.starting.size || isMoving(view.statuses) ? SOON_MS : NOW_AND_THEN_MS : null);

  return { ...view, load: store.load, look: store.look, save: store.flush, change: store.change, changeNow: store.changeNow, restart: store.restart };
}
