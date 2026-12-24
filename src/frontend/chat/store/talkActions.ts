import memoize from 'lodash/memoize';
import type { ChatPageApi, RestoreMode, RevertPreview } from '@/frontend/chat/api';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { createActions } from './actions';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core } from './core';
import { joinTexts, type Drafts } from './drafts';
import { findMessage, messageBeside, placeMessage } from './messagePages';
import type { SendingMessages } from './sending';

interface Options {
  api: ChatPageApi;
  core: Core;
  changes: Changes;
  chats: Chats;
  drafts: Drafts;
  sending: SendingMessages;
  actions: ReturnType<typeof createActions>;
}

export interface NewWords {
  text: string;
  files?: FileReference[];
}

/** What a person does with one place of a talk: leave a message out, go back to it, go on from it in another chat. */
export function createTalkActions({ api, core, changes, chats, drafts, sending, actions }: Options) {
  const beside = async (
    chatId: string, messageId: string, side: 'before' | 'after', fits: (message: FlujoChatMessage) => boolean,
  ): Promise<string | undefined> => {
    const read = side === 'before' ? chats.readBefore : chats.readAfter;
    const look = () => messageBeside(core.server.content(chatId)?.pages ?? [], messageId, side, fits);
    let place = look();
    for (let last: string | undefined; place.readFrom !== undefined && place.readFrom !== last; place = look()) {
      last = place.readFrom;
      await read(chatId, last);
    }
    if (place.readFrom !== undefined) throw new Error('The messages beside this one could not be read.');
    return place.found?.id;
  };

  const branchChat = async (chatId: string, messageId: string, title: string, answerer?: ChatSetup['answerer']) => {
    const setup = core.server.content(chatId)?.setup;
    const branch = await api.branchChat(chatId, messageId, title);
    if (setup && answerer) await actions.changeSetup(branch, { ...setup, answerer });
    return branch;
  };

  return {
    async leaveOut(chatId: string, messageId: string, disabled: boolean) {
      const marked = memoize((message: FlujoChatMessage) => ({ ...message, disabled }));
      const messageIn = (pages = core.server.content(chatId)?.pages) => pages && findMessage(pages, messageId);
      await changes.make({
        chats: new Set([chatId]),
        content(content) {
          const message = messageIn(content?.pages);
          return content && message
            ? { ...content, pages: placeMessage(content.pages, marked(message)) ?? content.pages }
            : content;
        },
        lanes: [`leave-out:${messageId}`],
        request: () => api.leaveOut(chatId, messageId, disabled),
        about: 'message',
        id: messageId,
        refused: 'chat.page.marksNotSaved',
        isIn: () => Boolean((messageIn() ?? { disabled }).disabled) === disabled,
      });
    },
    /**
     * The first message that goes when the person goes back to this one: their own message goes into the box again, an
     * answer stays. Nothing means that nothing stands behind it.
     */
    firstToTakeOut: async (chatId: string, messageId: string, isMine: boolean) => isMine
      ? messageId
      : beside(chatId, messageId, 'after', ({ role, depth }) => role !== 'tool' && role !== 'system' && !depth),
    async goBack(chatId: string, { messageId, previewId }: RevertPreview, mode: RestoreMode, words?: NewWords) {
      const { operationId } = await api.goBack(chatId, messageId, previewId, mode);
      if (words && mode !== 'files-only') {
        drafts.change(chatId, { text: joinTexts(words.text, drafts.get(chatId)?.text ?? '') });
      }
      return operationId;
    },
    async undoGoBack(chatId: string, operationId: string, words?: NewWords) {
      await api.undoGoBack(chatId, operationId);
      const text = drafts.get(chatId)?.text;
      if (words && text?.startsWith(words.text)) {
        drafts.change(chatId, { text: text.slice(words.text.length).replace(/^\n\n/, '') });
      }
    },
    branchChat,
    /** The changed message and its answer stand in a chat of their own. This one stays as it is. */
    async sendInBranch(chatId: string, messageId: string, words: NewWords, title: string) {
      const setup = core.server.content(chatId)?.setup;
      const last = await beside(chatId, messageId, 'before', ({ role, depth }) => role !== 'system' && !depth);
      if (last === undefined) {
        if (!setup) throw new Error('This chat is not loaded.');
        return sending.startBeside({ ...words, setup });
      }
      const branch = await branchChat(chatId, last, title);
      sending.send(branch, { ...words, when: 'now' });
      return branch;
    },
  };
}
