import type { ChatPageStreamHandlers } from '@/frontend/chat/api';
import type { ChatPageWord, Positions } from '@/shared/types/chatPage';

/** Often enough that a page whose clock a test moves on still hears one in time. */
const PING_EVERY_MS = 50;
const SAID_PING_EVERY_MS = 15_000;

/** Whoever hears a stand-in server. A window opens its next connection before it closes the last one, so there can be two. */
export function createListeners() {
  const all = new Set<ChatPageStreamHandlers>();
  return {
    say(word: ChatPageWord) {
      for (const { onWord } of all) onWord(word);
    },
    listen(handlers: ChatPageStreamHandlers, positions: () => Positions): () => void {
      const now = () => ({ now: Date.now(), from: positions() });
      const pings = setInterval(() => handlers.onWord({ type: 'ping', data: now() }), PING_EVERY_MS);
      all.add(handlers);
      queueMicrotask(() => handlers.onWord({ type: 'hello', data: { life: 'demo', pingEvery: SAID_PING_EVERY_MS, ...now() } }));
      return () => {
        clearInterval(pings);
        all.delete(handlers);
      };
    },
  };
}
