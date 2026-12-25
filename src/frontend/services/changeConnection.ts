"use client";

import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { serverNow } from './serverClock';
import { CHANGE_TOPICS, type ChangeTopic, type ChangeWord } from '@/shared/types/changes';
import type { ChatPageWord } from '@/shared/types/chatPage';

type Hello = Extract<ChatPageWord, { type: 'hello' }>;
export type HeardWord = ChangeWord | Hello | Extract<ChatPageWord, { type: 'ping' }>;

const ASKS = 'what changed?';

/**
 * Hears `GET /v1/chat/stream?changes=only` on one connection for all windows of this browser, because a browser allows
 * only a few to one address: the window that holds the lock has the connection and passes each word on. When it closes
 * or its connection breaks, the next window takes over. Where the browser has no locks, as over the home network without
 * HTTPS, each window has its own connection. Returns the function that ends it.
 */
export function hearChanges(hear: (word: HeardWord) => void, broke: () => void): () => void {
  const url = withWorkspaceUrl('/v1/chat/stream?changes=only');
  let source: EventSource | undefined;
  const connect = (heard: (word: HeardWord) => void) => {
    source = new EventSource(url);
    for (const type of ['hello', 'unchanged', 'changed', 'ping'] satisfies Array<HeardWord['type']>) {
      source.addEventListener(type, (event) => heard({ type, data: JSON.parse((event as MessageEvent<string>).data) } as HeardWord));
    }
    source.onerror = broke;
  };
  if (!('locks' in navigator) || typeof BroadcastChannel !== 'function') {
    connect(hear);
    return () => source?.close();
  }

  const channel = new BroadcastChannel(url);
  const ended = new AbortController();
  const changedAt = new Map<ChangeTopic, number>();
  let hello: Hello | undefined;
  const passOn = (word: HeardWord) => {
    if (word.type === 'hello') hello = word;
    if (word.type === 'unchanged') for (const topic of CHANGE_TOPICS) changedAt.set(topic, Date.now() - word.data[topic]);
    if (word.type === 'changed') for (const topic of word.data.topics) changedAt.set(topic, Date.now());
    channel.postMessage(word);
    hear(word);
  };
  const answer = () => {
    if (!hello || changedAt.size === 0) return;
    channel.postMessage({ ...hello, data: { ...hello.data, now: serverNow() } });
    channel.postMessage({ type: 'unchanged', data: Object.fromEntries([...changedAt].map(([topic, at]) => [topic, Date.now() - at])) });
  };
  channel.onmessage = ({ data }: MessageEvent<HeardWord | typeof ASKS>) => {
    if (data === ASKS) answer();
    else hear(data);
  };
  channel.postMessage(ASKS);
  void navigator.locks.request(url, { signal: ended.signal }, () => new Promise<void>((letGo) => {
    ended.signal.addEventListener('abort', () => letGo());
    connect(passOn);
  })).catch(() => undefined);
  return () => {
    ended.abort();
    source?.close();
    channel.close();
  };
}
