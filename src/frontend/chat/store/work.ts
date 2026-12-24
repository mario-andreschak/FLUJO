import isEqual from 'lodash/isEqual';
import type { ChatPageApi } from '@/frontend/chat/api';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { isRefusal, type Asking } from './asking';
import type { Core } from './core';
import type { ChatWork } from './state';

export type WorkTopic = keyof ChatWork;

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
}

interface Reading {
  followers: number;
  look: () => Promise<void>;
  stop: () => void;
}

const LOOK_AGAIN_MS = 3_000;

const movedBy: Partial<Record<ExecutionEvent['type'], readonly WorkTopic[]>> = {
  'workflow:update': ['workflows'],
  'team:update': ['teams'],
  'run:start': ['workflows', 'teams', 'opinions'],
  'run:done': ['workflows', 'teams', 'opinions'],
};

/**
 * Work beside the talk, such as a team. It is read once for everybody who shows it: when somebody begins to, when the
 * server says that it moved, and again and again only while it goes on and the page is seen.
 */
export function createChatWork({ api, asking, core }: Options) {
  const readings = new Map<string, Reading>();
  const nameOf = (chatId: string, topic: WorkTopic) => `${topic}:${chatId}`;

  const show = (chatId: string, part: ChatWork) => {
    const { work } = core.state.getState();
    const known = { ...work.get(chatId), ...part };
    if (isEqual(known, work.get(chatId))) return;
    const stillLoaded = [...work].filter(([id]) => core.server.content(id));
    core.setLocal({ work: new Map([...stillLoaded, [chatId, known]]) });
    core.publish();
  };

  const createReading = <Value>(
    read: () => Promise<Value>, goesOn: (value: Value) => boolean, tell: (value: Value) => void,
  ): Reading => {
    let isOver = false;
    let isReading = false;
    let hasMoved = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const lookLater = () => {
      timer = setTimeout(() => {
        if (document.visibilityState === 'visible') void look();
        else lookLater();
      }, LOOK_AGAIN_MS);
    };

    const look = async () => {
      hasMoved = true;
      if (isReading) return;
      isReading = true;
      clearTimeout(timer);
      let value: Value | undefined;
      while (hasMoved && !isOver) {
        hasMoved = false;
        value = await asking.until(read, { isFinal: error => isOver || isRefusal(error) })
          .catch(() => undefined);
        if (value && !isOver) tell(value);
      }
      isReading = false;
      if (value && !isOver && goesOn(value)) lookLater();
    };

    return {
      followers: 0,
      look,
      stop() {
        isOver = true;
        clearTimeout(timer);
      },
    };
  };

  const readingOf: Record<WorkTopic, (chatId: string) => Reading> = {
    workflows: chatId => createReading(
      () => api.workflows(chatId),
      runs => runs.some(({ status }) => status === 'running'),
      workflows => show(chatId, { workflows }),
    ),
    teams: chatId => createReading(
      () => api.teams(chatId),
      teams => teams.some(({ status }) => status === 'working'),
      teams => show(chatId, { teams }),
    ),
    opinions: chatId => createReading(
      () => api.secondOpinions(chatId),
      opinions => opinions.length > 0,
      opinions => show(chatId, { opinions }),
    ),
  };

  const look = async (chatId: string, topic: WorkTopic) => readings.get(nameOf(chatId, topic))?.look();

  return {
    look,
    /** Returns what ends it. What was known stays and is shown at once the next time. */
    follow(chatId: string, topic: WorkTopic): () => void {
      const name = nameOf(chatId, topic);
      const reading = readings.get(name) ?? readingOf[topic](chatId);
      readings.set(name, reading);
      reading.followers += 1;
      void reading.look();
      return () => {
        reading.followers -= 1;
        if (reading.followers) return;
        reading.stop();
        readings.delete(name);
      };
    },
    /** The person or the server was away: what is shown may be old. */
    lookAgain() {
      for (const reading of readings.values()) void reading.look();
    },
    hear({ type, conversationId }: ExecutionEvent) {
      for (const topic of movedBy[type] ?? []) void look(conversationId, topic);
    },
  };
}

export type ChatWorkReader = ReturnType<typeof createChatWork>;
