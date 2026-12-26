import { CHANGE_TOPICS, type ChangeTopic } from '@/shared/types/changes';

const PING_EVERY_MS = 15_000;

/** The window's side of `GET /v1/chat/stream?changes=only` in a test: every connection it opened, and FLUJO's words on it. */
export class ChangeStream extends EventTarget {
  static opened: ChangeStream[] = [];
  onerror: (() => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    super();
    ChangeStream.opened.push(this);
  }

  close(): void {
    this.closed = true;
  }

  say(name: string, data: unknown): void {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }

  hello(sameFor: Partial<Record<ChangeTopic, number>> = {}, pingEvery = PING_EVERY_MS): void {
    this.say('hello', { life: 'one', pingEvery, now: Date.now(), from: { chats: {} } });
    this.say('unchanged', { ...Object.fromEntries(CHANGE_TOPICS.map((topic) => [topic, Number.MAX_SAFE_INTEGER])), ...sameFor });
  }

  changed(...topics: ChangeTopic[]): void {
    this.say('changed', { topics });
  }

  /** FLUJO ends, and starts again at another port. */
  moves(from: string, to: string): void {
    this.say('changed', { topics: ['address'], moves: { from, to } });
  }

  ping(): void {
    this.say('ping', { now: Date.now(), from: { chats: {} } });
  }
}

export function installChangeStream() {
  ChangeStream.opened = [];
  globalThis.EventSource = ChangeStream as unknown as typeof EventSource;
  const open = () => ChangeStream.opened.filter((stream) => !stream.closed && stream.url.startsWith('/v1/chat/stream'));
  return {
    open,
    changed(...topics: ChangeTopic[]) { for (const stream of open()) stream.changed(...topics); },
    /** Lets time pass in which FLUJO only sends its signs of life. */
    async quiet(ms: number, passTime: (ms: number) => Promise<unknown>) {
      for (let passed = 0; passed < ms; passed += PING_EVERY_MS) {
        for (const stream of open()) stream.ping();
        await passTime(PING_EVERY_MS);
      }
    },
  };
}
