import { useState } from 'react';
import { storePerWorkspace, useChangesStore } from '@/frontend/hooks/useChangesStore';
import { useSteadyWhilePressed } from '@/frontend/hooks/useSteadyWhilePressed';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { mcpService } from '@/frontend/services/mcp';
import { AppsStore } from './appsStore';

const storeOfWorkspace = storePerWorkspace(() => new AppsStore(mcpService));

/** The apps, how they are doing and who uses them, as FLUJO says it. Changes save themselves. */
export function useApps() {
  const [store] = useState(storeOfWorkspace);
  const { view: { items: apps, ...view }, change } = useChangesStore(store);
  useUpToDate(['servers'], store.refresh);
  useUpToDate(['agents', 'automations', 'personas', 'servers'], store.readUsage);
  const usage = useSteadyWhilePressed(view.usage);
  return { store, apps, ...view, usage, change };
}
