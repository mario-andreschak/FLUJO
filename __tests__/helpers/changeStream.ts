import { CHANGE_TOPICS, type ChangeHello, type ChangeTopic } from '@/shared/types/changes';

/** The window's side of `GET /api/changes` in a test: every connection it opened, and FLUJO's words on it. */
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

  private say(name: string, data: unknown): void {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }

  hello(sameFor: Partial<Record<ChangeTopic, number>> = {}): void {
    const word: ChangeHello = {
      pingEvery: 15_000,
      sameFor: { ...Object.fromEntries(CHANGE_TOPICS.map((topic) => [topic, Infinity])) as Record<ChangeTopic, number>, ...sameFor },
    };
    this.dispatchEvent(new MessageEvent('hello', { data: JSON.stringify(word, (_key, value) => value === Infinity ? Number.MAX_SAFE_INTEGER : value) }));
  }

  changed(...topics: ChangeTopic[]): void {
    this.say('changed', { topics });
  }

  ping(): void {
    this.say('ping', {});
  }
}

export function installChangeStream() {
  ChangeStream.opened = [];
  globalThis.EventSource = ChangeStream as unknown as typeof EventSource;
  const open = () => ChangeStream.opened.filter((stream) => !stream.closed && stream.url.startsWith('/api/changes'));
  return {
    open,
    changed(...topics: ChangeTopic[]) { for (const stream of open()) stream.changed(...topics); },
  };
}
