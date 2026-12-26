"use client";

import { useCallback, useEffect, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { discoverWorkspaces, type DiscoveryOutcome } from '@/frontend/utils/workspaceDiscovery';
import type { FolderProblem } from '@/shared/folderProblemTexts';
import type { GoneWorkspace } from '@/shared/types/gone';

type Ready = Extract<DiscoveryOutcome, { kind: 'ready' }>;

/** Why nobody gets in yet. */
export type NotInYet =
  | { kind: 'loading' | 'slow' | 'migrating' }
  | { kind: 'folders'; problem?: FolderProblem }
  | { kind: 'no-workspace' }
  /** A link named a workspace this person cannot open; `open` is where to go instead. */
  | { kind: 'link-not-found'; name: string | null; open: string }
  | { kind: 'workspace-deleted'; gone: GoneWorkspace; open: string | null }
  | Exclude<DiscoveryOutcome, { kind: 'ready' | 'cancelled' }>;

const LOOK_AGAIN_MS = 10_000;
/** FLUJO opens by itself once this is over. While the first owner is paired nothing may take the page away: it shows the new credential once. */
const GOES_BY: ReadonlySet<NotInYet['kind']> = new Set(['unavailable', 'accounts-damaged', 'no-sign-in', 'not-open-here', 'no-workspace']);

/** Asks whether this browser may open FLUJO until it may, and says meanwhile why not. `open` answers what is in the way after all. */
export function useWayIn(open: (found: Ready) => NotInYet | void | Promise<NotInYet | void>): { notInYet: NotInYet; lookAgain: () => void } {
  const [notInYet, setNotInYet] = useState<NotInYet>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const onReady = useLatest(open);
  const lookAgain = useCallback(() => {
    setNotInYet((now) => (GOES_BY.has(now.kind) ? now : { kind: 'loading' }));
    setRound((last) => last + 1);
  }, []);
  useEffect(() => {
    let isOver = false;
    const say = (next: NotInYet) => { if (!isOver) setNotInYet(next); };
    void discoverWorkspaces({
      isCancelled: () => isOver,
      onMigrating: () => say({ kind: 'migrating' }),
      onFolderProblem: (problem) => say({ kind: 'folders', problem }),
      onSlow: () => { if (!isOver) setNotInYet((now) => (now.kind === 'loading' ? { kind: 'slow' } : now)); },
    }).then(async (outcome) => {
      if (isOver || outcome.kind === 'cancelled') return;
      const next = outcome.kind === 'ready' ? await onReady.current(outcome) : outcome;
      if (next) say(next);
    });
    return () => { isOver = true; };
  }, [round, onReady]);
  useInterval(lookAgain, GOES_BY.has(notInYet.kind) ? LOOK_AGAIN_MS : null);
  return { notInYet, lookAgain };
}
