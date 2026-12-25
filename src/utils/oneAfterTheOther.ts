interface Line<Key> {
  get(key: Key): Promise<unknown> | undefined;
  set(key: Key, turn: Promise<unknown>): unknown;
  delete(key: Key): boolean;
}

/** Runs `task` once everything that came before it under the same key has ended, well or not. */
export function oneAfterTheOther<Key, Value>(line: Line<Key>, key: Key, task: () => Promise<Value>): Promise<Value> {
  const start = () => task();
  const turn = (line.get(key) ?? Promise.resolve()).then(start, start);
  line.set(key, turn);
  const leave = () => { if (line.get(key) === turn) line.delete(key); };
  turn.then(leave, leave);
  return turn;
}
