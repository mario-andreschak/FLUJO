import type { ChatPageApi } from '@/frontend/chat/api';
import type { ChatPageWord, Matter, MattersAnswer } from '@/shared/types/chatPage';
import { detailOf, type Asking } from './asking';
import type { Core } from './core';
import { createNumberedCopy } from './numberedCopy';

type MattersWord = Extract<ChatPageWord, { type: 'matters' }>['data'];

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  onMoved: () => void;
}

/** Everything that waits for the person, in all chats. The cards in a chat are the matters of that chat. */
export function createMatters({ api, asking, core, onMoved }: Options) {
  const { server } = core;
  const trouble = (error?: unknown) => core.setProblem(
    'matters',
    undefined,
    error ? { key: 'chat.page.mattersNotLoaded', detail: detailOf(error) } : undefined,
  );
  const withMatters = (matters: Iterable<Matter>) => new Map([...matters].map(matter => [matter.id, matter]));

  const copy = createNumberedCopy<MattersWord, MattersAnswer>({
    asking,
    request: () => api.needsYou(),
    install(answer) {
      server.setMatters(withMatters(answer.matters));
      core.setLocal({ mattersLoaded: true });
      return answer.version;
    },
    apply({ opened, closed }) {
      const next = new Map([...server.matters(), ...withMatters(opened)]);
      for (const id of closed) next.delete(id);
      server.setMatters(next);
    },
    onMoved,
    onFailed: trouble,
    onTrouble: trouble,
    isFinal: () => false,
  });

  return {
    copy,
    /** The open matters of one chat, read with that chat. */
    offer(chatId: string, matters: Matter[], version: number) {
      if (version < (copy.position() ?? 0)) return;
      const others = [...server.matters().values()].filter(matter => matter.chat !== chatId && matter.helper !== chatId);
      server.setMatters(withMatters([...others, ...matters]));
    },
  };
}

export type MattersCopy = ReturnType<typeof createMatters>;
