'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatTopic } from '../store';
import { useChatActions, useChatStore } from '../store/react';

export interface ServerCopy<Value> {
  value?: Value;
  /** Set while there is no answer. What was read before stays. */
  problem?: string;
  /** The server said no, and asking again changes nothing. */
  refused?: true;
  /** The status of the refusal. */
  status?: number;
  reload: () => void;
}

const wordsOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** One request at a time, however often something changes meanwhile; the last change is always read. */
function createReader<Value>(
  ask: ReturnType<typeof useChatActions>['ask'],
  read: () => Promise<Value>,
  show: (change: Partial<ServerCopy<Value>>) => void,
) {
  const gone = new AbortController();
  const tell = (change: Partial<ServerCopy<Value>>) => {
    if (!gone.signal.aborted) show(change);
  };
  let wanted = 0;
  let isReading = false;
  const readAll = async () => {
    for (let asked = -1; asked !== wanted && !gone.signal.aborted;) {
      asked = wanted;
      try {
        const value = await ask(read, {
          signal: gone.signal,
          onTrouble: error => tell({ problem: error === undefined ? undefined : wordsOf(error) }),
        });
        tell({ value, problem: undefined, refused: undefined, status: undefined });
      } catch (error) {
        tell({ problem: wordsOf(error), refused: true, status: (error as { status?: number }).status });
      }
    }
    isReading = false;
  };
  return {
    again() {
      wanted += 1;
      if (isReading) return;
      isReading = true;
      void readAll();
    },
    stop: () => gone.abort(),
  };
}

/** Reads something of the server when a part is shown, and again whenever `version` is another one. */
export function useServerCopy<Value>(read: () => Promise<Value>, version: unknown): ServerCopy<Value> {
  const { ask } = useChatActions();
  const [copy, setCopy] = useState<{ of: typeof read } & Partial<ServerCopy<Value>>>({ of: read });
  const reader = useRef<ReturnType<typeof createReader<Value>>>(undefined);
  useEffect(() => {
    const made = createReader(ask, read, change =>
      setCopy(before => ({ ...(before.of === read ? before : { of: read }), ...change })));
    reader.current = made;
    return made.stop;
  }, [ask, read]);
  const reload = useCallback(() => reader.current?.again(), []);
  useEffect(reload, [reload, ask, read, version]);
  const known = copy.of === read ? copy : undefined;
  return useMemo(() => ({ ...known, reload }), [known, reload]);
}

/** Changes whenever the server said that this topic of the chat changed. */
export function useChangesOf(chatId: string, topic: ChatTopic): number | undefined {
  return useChatStore(state => state.chats.get(chatId)?.changes?.[topic]);
}
