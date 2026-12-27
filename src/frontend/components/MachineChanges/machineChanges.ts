'use client';

import { useEffect, useSyncExternalStore } from 'react';
import type { MachineChangeKind, MachineChangeView } from '@/shared/types/fleet';
import { mayNow } from '@/frontend/access/rights';
import { FLEET_API } from '@/frontend/components/Fleet/api';
import { useLatest } from '@/frontend/hooks/useLatest';
import { keepUpToDate } from '@/frontend/services/changes';
import { onWorkspaceChanged } from '@/frontend/utils/workspaceSelection';

/** What linked machines' work changed in this workspace (#1926), read once for every mark a page shows. */

const NONE: readonly MachineChangeView[] = [];
const UNDONE_EVENT = 'flujo:machine-change-undone';
/** The person's own save settles a change, so the marks are read again after one. */
const READ_AGAIN_ON = ['flujo:models-changed', 'flujo:mcp-server-config-changed'] as const;

interface MachineChangesState {
  changes: readonly MachineChangeView[];
  stale: boolean;
}

const EMPTY_STATE: MachineChangesState = { changes: NONE, stale: false };
let state = EMPTY_STATE;
let latestRead = 0;
let stopWatching: (() => void) | null = null;
let checkAgain: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(changes: readonly MachineChangeView[], stale: boolean): void {
  if (changes === state.changes && stale === state.stale) return;
  if (changes.length === 0 && state.changes.length === 0 && stale === state.stale) return;
  state = { changes, stale };
  listeners.forEach(listener => listener());
}

/** Reads the changes again, for who may see the machines. When that fails, the ones already shown stay and are marked old. */
async function refreshMachineChanges(): Promise<boolean> {
  if (!mayNow('installation')) return true;
  const read = ++latestRead;
  try {
    const response = await fetch(FLEET_API.changes, { cache: 'no-store' });
    const body = await response.json() as { changes?: unknown };
    if (read !== latestRead) return true;
    if (!response.ok || !Array.isArray(body.changes)) {
      publish(state.changes, true);
      return false;
    }
    publish(body.changes as MachineChangeView[], false);
    return true;
  } catch {
    if (read === latestRead) publish(state.changes, true);
    return false;
  }
}

function watch(): () => void {
  const stopCurrent = keepUpToDate(() => ['fleet'], refreshMachineChanges, 500);
  checkAgain = stopCurrent.checkAgain;
  READ_AGAIN_ON.forEach(name => window.addEventListener(name, stopCurrent.checkAgain));
  const stopWorkspace = onWorkspaceChanged(() => { publish(NONE, false); });
  return () => {
    READ_AGAIN_ON.forEach(name => window.removeEventListener(name, stopCurrent.checkAgain));
    checkAgain = null;
    stopCurrent();
    stopWorkspace();
    latestRead += 1;
    state = EMPTY_STATE;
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

export function useMachineChangesState(): MachineChangesState {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY_STATE);
}

export function useMachineChanges(): readonly MachineChangeView[] {
  return useMachineChangesState().changes;
}

export function checkMachineChangesAgain(): void {
  checkAgain?.();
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
