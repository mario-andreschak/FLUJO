interface Waiting {
  mode: LockMode;
  start: () => Promise<void>;
}

/** The locks that the windows of one browser share, for jsdom, which has none. Each call begins with none taken. */
export function standInLocks(): void {
  const locks = new Map<string, { held: LockMode[]; queue: Waiting[] }>();
  const lockOf = (name: string) => {
    const lock = locks.get(name) ?? { held: [], queue: [] };
    locks.set(name, lock);
    return lock;
  };
  const goOn = (name: string) => {
    const { held, queue } = lockOf(name);
    while (queue.length && (!held.length || (queue[0].mode === 'shared' && held[0] === 'shared'))) {
      const { mode, start } = queue.shift()!;
      held.push(mode);
      void start().finally(() => {
        held.splice(held.indexOf(mode), 1);
        goOn(name);
      });
    }
  };
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (name: string, { mode = 'exclusive', signal }: LockOptions, whileHeld: () => unknown) =>
        new Promise((resolve, reject) => {
          const { queue } = lockOf(name);
          const waiting: Waiting = {
            mode,
            start: () => Promise.resolve().then(whileHeld).then(resolve, reject),
          };
          signal?.addEventListener('abort', () => {
            if (queue.includes(waiting)) {
              queue.splice(queue.indexOf(waiting), 1);
              reject(signal.reason);
            }
          });
          queue.push(waiting);
          goOn(name);
        }),
      query: async () => ({
        held: [...locks].flatMap(([name, { held }]) => held.map(mode => ({ name, mode }))),
        pending: [],
      }),
    },
  });
}

/** What windows say to each other, for jsdom. `asleep` ones neither hear nor say anything. */
export class StandInChannel {
  static open: StandInChannel[] = [];
  asleep = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;

  constructor(readonly name: string) {
    StandInChannel.open.push(this);
  }

  postMessage(data: unknown): void {
    if (this.asleep) return;
    const others = StandInChannel.open.filter(other => other !== this && other.name === this.name);
    setTimeout(() => {
      for (const other of others) if (!other.asleep && StandInChannel.open.includes(other)) other.onmessage?.({ data });
    }, 0);
  }

  close(): void {
    StandInChannel.open = StandInChannel.open.filter(other => other !== this);
  }
}

/** At an address that is not encrypted a browser has no locks, and its windows can only talk to each other. */
export function windowsWithoutLocks(): void {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  StandInChannel.open = [];
  Object.assign(globalThis, { BroadcastChannel: StandInChannel });
}
