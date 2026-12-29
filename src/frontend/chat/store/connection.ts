import type { ChatPageApi } from '@/frontend/chat/api';
import { answeredBy } from '@/frontend/services/pageBuild';
import { serverSaysItIs } from '@/frontend/services/serverClock';
import type { ChatPageStreamRequest, ChatPageWord } from '@/shared/types/chatPage';
import type { Asking } from './asking';

interface Options {
  api: ChatPageApi;
  asking: Asking;
  request: () => ChatPageStreamRequest;
  /** `chat` is the one this stream is about, which may not be open any more. */
  onWord: (word: ChatPageWord, chat: string | undefined) => void;
  onConnected: (connected: boolean) => void;
  /** The server started anew. */
  onNewLife: () => void;
}

const HEARD_JUST_NOW_MS = 2_000;
/** Signs of life may come late, so the stream is not given up for one that is missing. */
const PATIENCE_MS = 30_000;

/** The one stream of this window. When it breaks or falls silent it is opened again, with longer and longer pauses. */
export function createConnection({ api, asking, request, onWord, onConnected, onNewLife }: Options) {
  let wanted = false;
  let running: Promise<void> | undefined;
  let endStream: ((lost: boolean) => void) | undefined;
  let followed: string | undefined;
  let life: string | undefined;
  let longestSilence = PATIENCE_MS;
  let heardAt = 0;
  /** How many tries in a row nothing was heard of. */
  let broken = 0;

  const oneStream = (onHello: () => void) => new Promise<boolean>(resolve => {
    let silence: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    const end = (lost: boolean) => {
      ended = true;
      clearTimeout(silence);
      close();
      resolve(lost);
    };
    const waitForWord = () => {
      clearTimeout(silence);
      silence = setTimeout(() => end(true), longestSilence);
    };
    const { chat } = request();
    heardAt = Date.now();
    endStream = end;
    followed = chat;
    waitForWord();
    const close = api.stream(request, {
      onLost: () => end(true),
      onWord(word) {
        if (ended) return;
        heardAt = Date.now();
        if (word.type === 'hello' || word.type === 'ping') serverSaysItIs(word.data.now);
        if (word.type === 'hello') {
          answeredBy(word.data.build);
          longestSilence = Math.max(PATIENCE_MS, word.data.pingEvery * 2);
          if (life !== undefined && life !== word.data.life) onNewLife();
          life = word.data.life;
          onHello();
        }
        waitForWord();
        onWord(word, chat);
      },
    });
  });

  const run = async () => {
    broken = 0;
    while (wanted) {
      const lost = await oneStream(() => {
        if (broken) asking.renew();
        broken = 0;
        onConnected(true);
      });
      if (!lost) continue;
      life ??= 'unknown';
      onConnected(false);
      await asking.pause(broken);
      broken += 1;
    }
  };

  return {
    open() {
      wanted = true;
      running ??= run().finally(() => { running = undefined; });
    },
    /** Another chat is opened: the stream has to be about that one. Says whether it is already. */
    follow(): boolean {
      const follows = request().chat === followed;
      if (!follows) endStream?.(false);
      return follows;
    },
    /**
     * A stream from before the device slept, or from before the network changed, may be dead without having ended. The
     * tries that failed until now do not make the next pause longer.
     */
    doubt() {
      broken = Math.min(broken, 1);
      if (Date.now() - heardAt > HEARD_JUST_NOW_MS) endStream?.(true);
    },
    close() {
      wanted = false;
      endStream?.(false);
    },
  };
}
