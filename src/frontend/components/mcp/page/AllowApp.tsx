'use client';

import { waitsForApproval } from '@/shared/types/mcp/appStatus';
import AppApproval from './AppApproval';
import { stateOf } from './appFacts';
import { useApps } from './useApps';

/** The button to allow an app, wherever its name stands, for as long as the app waits for that. */
export default function AllowApp({ name }: { name: string }) {
  const { store, apps, statuses, starting } = useApps();
  const app = apps.find(known => known.name === name);
  const state = app && stateOf(app, statuses[name], starting.has(name));
  if (state?.kind !== 'broken' || !waitsForApproval(state.errorCode)) return null;
  return <AppApproval app={app!} onAllowed={() => void store.restart(name)} />;
}
