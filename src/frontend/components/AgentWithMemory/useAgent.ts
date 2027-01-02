"use client";

import { useCallback, useRef, useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { personasService, type PersonaDetail } from '@/frontend/services/personas';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import { queryOf } from './usePart';
import { reasonOf, RequestError } from '@/frontend/utils/request';

const READS_APART_MS = 3_000;

export type AgentLoad =
  | { kind: 'loading' }
  | { kind: 'failed'; reason: string }
  | { kind: 'gone' }
  | { kind: 'ready'; detail: PersonaDetail };

export type SaveState = 'none' | 'saving' | 'saved';

export interface LoadedAgent {
  load: AgentLoad;
  /** Answers `false` when the agent could not be read. */
  reload: () => Promise<boolean>;
  /** Makes a change and shows the new state. Rejects when it fails. */
  change: <T>(action: () => Promise<T>) => Promise<T>;
  /** A part of the page that is read with it. Returns how to stop that. */
  alsoRead: (read: () => Promise<void>) => () => void;
  /** Reads the results of so many ended tasks. */
  showEndedTasks: (count: number) => void;
  saveState: SaveState;
}

export function useAgent(agentId: string, openedTask?: string): LoadedAgent {
  const [load, setLoad] = useState<AgentLoad>({ kind: 'loading' });
  const [saves, setSaves] = useState({ open: 0, done: false });
  const [endedTasks, setEndedTasks] = useState<number>();
  const newest = useRef(0);
  const parts = useRef(new Set<() => Promise<void>>());
  const alsoRead = useCallback((read: () => Promise<void>) => {
    parts.current.add(read);
    return () => { parts.current.delete(read); };
  }, []);

  const readPage = useCallback(async () => {
    const request = ++newest.current;
    const next = await personasService.page(agentId, queryOf({ endedTasks, task: openedTask })).then(
      (detail): AgentLoad => ({ kind: 'ready', detail }),
      (cause): AgentLoad => (
        cause instanceof RequestError && cause.status === 404
          ? { kind: 'gone' }
          : { kind: 'failed', reason: reasonOf(cause) }
      ),
    );
    if (request !== newest.current) return true;
    setLoad((current) => (next.kind === 'failed' && current.kind === 'ready' ? current : next));
    return next.kind !== 'failed';
  }, [agentId, endedTasks, openedTask]);
  const reload = useCallback(async () => {
    const [isRead] = await Promise.all([readPage(), ...[...parts.current].map((read) => read())]);
    return isRead;
  }, [readPage]);

  useUpToDate(['personas', 'chats'], reload, { of: readPage, apartMs: READS_APART_MS });

  const change = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    setSaves((current) => ({ ...current, open: current.open + 1 }));
    let done = false;
    const allowLeaving = warnBeforeLeaving();
    try {
      const result = await action();
      done = true;
      return result;
    } finally {
      allowLeaving();
      await reload();
      setSaves((current) => ({ open: current.open - 1, done }));
    }
  }, [reload]);

  const saveState = saves.open > 0 ? 'saving' : saves.done ? 'saved' : 'none';
  return { load, reload, change, alsoRead, showEndedTasks: setEndedTasks, saveState };
}
