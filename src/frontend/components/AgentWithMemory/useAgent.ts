"use client";

import { useCallback, useRef, useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { invalidatePersonaSummaryCache } from '@/frontend/components/Personas/personaQueries';
import { PersonasApiError, personasService, type PersonaDetail } from '@/frontend/services/personas';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import { whenFree } from '@/frontend/services/personas/whenFree';
import { trashService } from '@/frontend/services/trash';
import type { TrashEntry } from '@/shared/types/trash';

const READS_APART_MS = 3_000;

export type AgentLoad =
  | { kind: 'loading' }
  | { kind: 'failed'; reason: string }
  | { kind: 'deleted'; entry: TrashEntry }
  | { kind: 'missing' }
  | { kind: 'ready'; detail: PersonaDetail };

export type SaveState = 'none' | 'saving' | 'waiting' | 'saved';

export interface LoadedAgent {
  load: AgentLoad;
  /** Answers `false` when the agent could not be read. */
  reload: () => Promise<boolean>;
  /** Makes a change, waits for an agent that works right now, and shows the new state. Rejects when it fails. */
  change: <T>(action: () => Promise<T>) => Promise<T>;
  saveState: SaveState;
}

async function whereItWent(agentId: string): Promise<AgentLoad> {
  const entries = await trashService.list('persona').catch(() => []);
  const entry = entries.find(({ itemId }) => itemId === agentId);
  return entry ? { kind: 'deleted', entry } : { kind: 'missing' };
}

export function useAgent(agentId: string): LoadedAgent {
  const [load, setLoad] = useState<AgentLoad>({ kind: 'loading' });
  const [saves, setSaves] = useState({ open: 0, waiting: 0, done: false });
  const newest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++newest.current;
    const next = await personasService.get(agentId).then(
      (detail): AgentLoad => ({ kind: 'ready', detail }),
      (cause): AgentLoad | Promise<AgentLoad> => (
        cause instanceof PersonasApiError && cause.status === 404
          ? whereItWent(agentId)
          : { kind: 'failed', reason: cause instanceof Error ? cause.message : String(cause) }
      ),
    );
    if (request !== newest.current) return true;
    setLoad((current) => (next.kind === 'failed' && current.kind === 'ready' ? current : next));
    return next.kind !== 'failed';
  }, [agentId]);

  useUpToDate(['personas'], reload, { of: agentId, apartMs: READS_APART_MS });

  const change = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    let waits = false;
    setSaves((current) => ({ ...current, open: current.open + 1 }));
    let done = false;
    const allowLeaving = warnBeforeLeaving();
    try {
      const result = await whenFree(action, () => {
        if (waits) return;
        waits = true;
        setSaves((current) => ({ ...current, waiting: current.waiting + 1 }));
      });
      done = true;
      return result;
    } finally {
      allowLeaving();
      invalidatePersonaSummaryCache();
      await reload();
      setSaves((current) => ({
        open: current.open - 1,
        waiting: current.waiting - (waits ? 1 : 0),
        done,
      }));
    }
  }, [reload]);

  const saveState = saves.waiting > 0 ? 'waiting' : saves.open > 0 ? 'saving' : saves.done ? 'saved' : 'none';
  return { load, reload, change, saveState };
}
