import { seenPartOf } from '@/shared/utils/talkTurns';
import type { TalkApi } from '@/frontend/chat/api';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { hitsIn } from '@/frontend/chat/talk/places/findWords';
import { changedFile } from '../../../__tests__/helpers/changedFile';
import type { DemoChat } from './demoServer';

interface DemoTalk {
  total: () => number;
  messageAt: (index: number) => FlujoChatMessage;
  /** Takes the last messages out, or puts them back. */
  setHidden: (count: number) => void;
  setLeftOut: (messageId: string, disabled: boolean) => void;
}

/** What the made-up server says about places in its talk and about work beside it. */
export function createDemoTalk(chat: DemoChat, { total, messageAt, setHidden, setLeftOut }: DemoTalk): TalkApi {
  let asked = chat.askedAis ?? [];
  const messages = () => Array.from({ length: total() }, (_, index) => messageAt(index));
  return {
    async findInChat(_, words) {
      return { hits: hitsIn([{ messages: messages() }], words) };
    },
    async previewGoBack(_, messageId) {
      return {
        messageId, previewId: messageId, isElsewhere: false,
        seen: seenPartOf(messages().slice(messages().findIndex(({ id }) => id === messageId))),
        files: [
          changedFile('src/shop/prices.json'), changedFile('src/shop/overview.tsx', { kind: 'new' }), changedFile('src/shop/old-prices.json', { kind: 'deleted' }),
        ],
      };
    },
    async goBack(_, messageId) {
      setHidden(total() - messages().findIndex(({ id }) => id === messageId));
      return [];
    },
    async undoGoBack() {
      setHidden(0);
      return [];
    },
    putFilesBack: async () => [],
    branchChat: async (_, messageId) => `branch-of-${messageId}`,
    correctMessage: async (_, messageId) => `version-of-${messageId}`,
    dropVersion: async () => undefined,
    async leaveOut(_, messageId, disabled) {
      setLeftOut(messageId, disabled);
      return { at: {} };
    },
    stopStep: async () => undefined,
    stateOfAgent: async () => 'idle',
    wakeAgent: async () => undefined,
    async askAnotherAi(_chat, _message, { answerers }) { asked = answerers?.length ? answerers.map(({ name }) => name) : ['Gemini']; },
    secondOpinions: async () => asked.length
      ? [{ id: 'opinion', participantNames: [...asked], state: 'asking', at: Date.now() }]
      : [],
    async actOnSecondOpinion() { asked = []; },
    stuckHelpers: async () => 0,
    letHelpersGoOn: async () => undefined,
    goal: async () => null,
    actOnGoal: async () => undefined,
    workflows: async () => chat.workflows ?? [],
    actOnWorkflow: async () => undefined,
    teams: async () => chat.teams ?? [],
    actOnTeam: async () => undefined,
    answerers: async () => [
      { kind: 'ai', id: 'claude', name: 'Claude' }, { kind: 'ai', id: 'gemini', name: 'Gemini' },
      { kind: 'agent', id: 'writer', name: 'Letter writer' },
    ],
  };
}
