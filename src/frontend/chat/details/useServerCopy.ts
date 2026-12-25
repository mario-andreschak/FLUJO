'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatTopic, ChatWord } from '../store';
import { useChatActions, useChatStore } from '../store/react';

export interface ServerCopy<Value> {
  value?: Value;
  /** Set while there is no answer. What was read before stays. */
  problem?: string;
  /** The server said no, and asking again changes nothing. */
  refused?: true;
  /** The status of the refusal. */
  status?: number;
  /** Ends when the answer is there. */
  reload: () => Promise<void>;
}

type Shown<Value> = Omit<ServerCopy<Value>, 'reload'>;
/** What was read before tells how much of it to read again. */
type Read<Value> = (known: Value | undefined) => Promise<Value>;

/** The server has nothing of the kind for this chat. */
export const isNotForThisChat = ({ status }: ServerCopy<unknown>) => status === 404 || status === 409 || status === 410;

/** The answer is that there is nothing. No answer because of trouble does not say that. */
export const hasNothing = (copy: ServerCopy<readonly unknown[] | object | null>) =>
  (Array.isArray(copy.value) ? !copy.value.length : !copy.value) && (!copy.problem || isNotForThisChat(copy));

export const wordsOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** One request at a time, however often something changes meanwhile; the last change is always read. */
function createReader<Value>(
  ask: ReturnType<typeof useChatActions>['ask'],
  read: Read<Value>,
  known: Value | undefined,
  show: (change: Partial<Shown<Value>>) => void,
) {
  const gone = new AbortController();
  let value = known;
  let wanted = 0;
  let reading: Promise<void> | undefined;
  let changesMeanwhile: Array<(value: Value) => Value> = [];

  const tell = (change: Partial<Shown<Value>>) => {
    if (gone.signal.aborted) return;
    if (change.value !== undefined) value = change.value;
    show(change);
  };
  const readAll = async () => {
    for (let asked = -1; asked !== wanted && !gone.signal.aborted;) {
      asked = wanted;
      changesMeanwhile = [];
      try {
        const answer = await ask(() => read(value), {
          signal: gone.signal,
          onTrouble: error => tell({ problem: error === undefined ? undefined : wordsOf(error) }),
        });
        tell({
          value: changesMeanwhile.reduce<Value>((before, change) => change(before), answer),
          problem: undefined, refused: undefined, status: undefined,
        });
      } catch (error) {
        tell({ problem: wordsOf(error), refused: true, status: (error as { status?: number }).status });
      }
    }
    reading = undefined;
  };
  /** Changes what is there, and what a reading under way brings. */
  const change = (next: (value: Value) => Value) => {
    if (reading) changesMeanwhile.push(next);
    if (value === undefined) return;
    const changed = next(value);
    if (changed !== value) tell({ value: changed });
  };
  return {
    value: () => value,
    again() {
      wanted += 1;
      return reading ??= readAll();
    },
    change,
    /** Asks for something that belongs to it and puts the answer in. */
    async add<Answer>(
      request: () => Promise<Answer>,
      withAnswer: (value: Value, answer: Answer) => Value,
      onTrouble: (error?: unknown) => void,
    ) {
      const answer = await ask(request, { signal: gone.signal, onTrouble });
      gone.signal.throwIfAborted();
      change(before => withAnswer(before, answer));
      return value!;
    },
    stop: () => gone.abort(),
  };
}

type Reader<Value> = ReturnType<typeof createReader<Value>>;

function useReader<Value>(read: Read<Value>) {
  const { ask } = useChatActions();
  const [shown, setShown] = useState<Shown<Value>>({});
  const reader = useRef<Reader<Value>>(undefined);
  useEffect(() => {
    const made = createReader(ask, read, reader.current?.value(), change => setShown(before => ({ ...before, ...change })));
    reader.current = made;
    return made.stop;
  }, [ask, read]);
  const reload = useCallback(async () => reader.current?.again(), []);
  return { copy: useMemo(() => ({ ...shown, reload }), [shown, reload]), reader };
}

/** Reads something of the server when a part is shown, and again whenever `version` is another one. */
export function useServerCopy<Value>(read: Read<Value>, version: unknown): ServerCopy<Value> {
  const { copy, reader } = useReader(read);
  useEffect(() => { void reader.current?.again(); }, [reader, read, version]);
  return copy;
}

/** Reads something of a chat once. From then on every word about the chat changes it, and it is read again only after a gap. */
export function useLiveCopy<Value>(
  chatId: string,
  read: Read<Value>,
  withWord: (value: Value, word: ChatWord) => Value,
) {
  const { listen } = useChatActions();
  const { copy, reader } = useReader(read);
  useEffect(() => {
    void reader.current?.again();
    return listen(chatId, word => {
      if (word) reader.current?.change(value => withWord(value, word));
      else void reader.current?.again();
    });
  }, [reader, read, listen, chatId, withWord]);
  return { copy, reader };
}

/** Changes whenever the server said that this topic of the chat changed. */
export function useChangesOf(chatId: string, topic: ChatTopic): number | undefined {
  return useChatStore(state => state.chats.get(chatId)?.changes?.[topic]);
}
