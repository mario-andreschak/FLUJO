import isEqual from 'lodash/isEqual';
import type { ChatPageApi } from '@/frontend/chat/api';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { isRefusal, problemOf, type Asking } from './asking';
import type { Chats } from './chats';
import type { Core } from './core';
import type { ChatProblem, ChatWork } from './state';

export type WorkTopic = keyof ChatWork;

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  chats: Chats;
}

interface Reading {
  followers: number;
  look: () => Promise<void>;
  stop: () => void;
}

const movedBy: { [Topic in WorkTopic]: ReadonlySet<ExecutionEvent['type']> } = {
  goal: new Set(['goal:update', 'run:start', 'run:done']),
  workflows: new Set(['workflow:update', 'run:start', 'run:done']),
  teams: new Set(['team:update', 'run:start', 'run:done']),
  stuckHelpers: new Set(['run:start', 'run:done', 'subflow:done']),
  opinions: new Set(['opinion:update']),
  meeting: new Set(['meeting:update']),
};

/**
 * Work beside the talk, such as a team. It is read once for everybody who shows it: when somebody begins to, when the
 * server says that it moved, and when the chat had to be read again.
 */
export function createChatWork({ api, asking, core, chats }: Options) {
  const readings = new Map<string, Reading>();
  const nameOf = (chatId: string, topic: WorkTopic) => `${topic}:${chatId}`;

  const read: { [Topic in WorkTopic]: (chatId: string) => Promise<ChatWork> } = {
    goal: async chatId => ({ goal: await api.goal(chatId) }),
    workflows: async chatId => ({ workflows: await api.workflows(chatId) }),
    teams: async chatId => ({ teams: await api.teams(chatId) }),
    stuckHelpers: async chatId => ({ stuckHelpers: await api.stuckHelpers(chatId) }),
    opinions: async chatId => ({ opinions: await api.secondOpinions(chatId) }),
    meeting: async chatId => ({ meeting: await api.meeting(chatId) }),
  };

  const show = (chatId: string, part: ChatWork) => {
    const { work } = core.state.getState();
    const known = { ...work.get(chatId), ...part };
    if (isEqual(known, work.get(chatId))) return;
    const stillLoaded = [...work].filter(([id]) => core.server.content(id));
    core.setLocal({ work: new Map([...stillLoaded, [chatId, known]]) });
    core.publish();
  };

  const createReading = (chatId: string, topic: WorkTopic): Reading => {
    const tell = (problem?: ChatProblem) => core.setProblem('work', nameOf(chatId, topic), problem);
    let isOver = false;
    let isReading = false;
    let hasMoved = false;
    /** While the chat is still being read, its words do not say yet what moves. When it is there, everybody hears so. */
    const isComing = () => chatId === core.openedChat() && !core.server.content(chatId);
    const look = async () => {
      hasMoved = true;
      if (isReading || isComing()) return;
      isReading = true;
      while (hasMoved && !isOver) {
        hasMoved = false;
        const part = await asking.until(() => read[topic](chatId), {
          isFinal: error => isOver || isRefusal(error),
          onTrouble: error => tell(error ? problemOf(error) : undefined),
        }).catch(error => {
          if (!isOver) tell({ ...problemOf(error), again: () => void look() });
          return undefined;
        });
        if (part && !isOver) {
          tell();
          show(chatId, part);
        }
      }
      isReading = false;
    };
    const forget = chats.listen(chatId, word => {
      if (word === undefined || (word.type === 'chat' && movedBy[topic].has(word.data.event.type))) void look();
    });
    return {
      followers: 0,
      look,
      stop() {
        isOver = true;
        tell();
        forget();
      },
    };
  };

  return {
    look: async (chatId: string, topic: WorkTopic) => readings.get(nameOf(chatId, topic))?.look(),
    /**
     * The parts of a page say what they show before the page says which chat it opens, so the first look waits until all
     * of them have spoken. Returns what ends it. What was known stays and is shown at once the next time. */
    follow(chatId: string, topic: WorkTopic): () => void {
      const name = nameOf(chatId, topic);
      const reading = readings.get(name) ?? createReading(chatId, topic);
      readings.set(name, reading);
      if (!reading.followers) void Promise.resolve().then(reading.look);
      reading.followers += 1;
      return () => {
        reading.followers -= 1;
        if (reading.followers) return;
        reading.stop();
        readings.delete(name);
      };
    },
  };
}

export type ChatWorkReader = ReturnType<typeof createChatWork>;
