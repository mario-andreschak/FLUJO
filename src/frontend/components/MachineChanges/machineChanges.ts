'use client';

import { useEffect, useSyncExternalStore } from 'react';
import type { MachineChangeKind, MachineChangeView } from '@/shared/types/fleet';
import { mayNow } from '@/frontend/access/rights';
import { FLEET_API } from '@/frontend/components/Fleet/api';
import { useLatest } from '@/frontend/hooks/useLatest';
import { onReturn } from '@/frontend/hooks/useOnReturn';
import { onWorkspaceChanged } from '@/frontend/utils/workspaceSelection';

/** What linked machines' work changed in this workspace (#1926), read once for every mark a page shows. */

const NONE: readonly MachineChangeView[] = [];
const UNDONE_EVENT = 'flujo:machine-change-undone';
/** The person's own save settles a change, so the marks are read again after one. */
const READ_AGAIN_ON = ['flujo:models-changed', 'flujo:mcp-server-config-changed'] as const;

let changes = NONE;
let latestRead = 0;
let stopWatching: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: readonly MachineChangeView[]): void {
  if (next.length === 0 && changes.length === 0) return;
  changes = next;
  listeners.forEach(listener => listener());
}

/** Reads the changes again, for who may see the machines. When that fails, the ones already shown stay. */
export async function refreshMachineChanges(): Promise<void> {
  if (!mayNow('installation')) return;
  const read = ++latestRead;
  try {
    const response = await fetch(FLEET_API.changes, { cache: 'no-store' });
    const body = await response.json() as { changes?: unknown };
    if (read === latestRead && response.ok && Array.isArray(body.changes)) publish(body.changes as MachineChangeView[]);
  } catch {
    // The next return or page reads them again.
  }
}

function watch(): () => void {
  const read = () => { void refreshMachineChanges(); };
  READ_AGAIN_ON.forEach(name => window.addEventListener(name, read));
  const stopReturns = onReturn(read);
  const stopWorkspace = onWorkspaceChanged(() => { publish(NONE); read(); });
  read();
  return () => {
    READ_AGAIN_ON.forEach(name => window.removeEventListener(name, read));
    stopReturns();
    stopWorkspace();
    latestRead += 1;
    changes = NONE;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  stopWatching ??= watch();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopWatching?.();
    stopWatching = null;
  };
}

export function useMachineChanges(): readonly MachineChangeView[] {
  return useSyncExternalStore(subscribe, () => changes, () => NONE);
}

export function machineChangeUndone(kind: MachineChangeKind): void {
  window.dispatchEvent(new CustomEvent<MachineChangeKind>(UNDONE_EVENT, { detail: kind }));
}

/** Lets a page load its items again after a change of that kind was taken back. */
export function useAfterMachineChangeUndone(kind: MachineChangeKind, reload: () => void): void {
  const latestReload = useLatest(reload);
  useEffect(() => {
    const undone = (event: Event) => { if ((event as CustomEvent<MachineChangeKind>).detail === kind) latestReload.current(); };
    window.addEventListener(UNDONE_EVENT, undone);
    return () => window.removeEventListener(UNDONE_EVENT, undone);
  }, [kind, latestReload]);
}
