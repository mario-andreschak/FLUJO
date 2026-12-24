import memoize from 'lodash/memoize';
import { v4 as uuid } from 'uuid';
import type { ChatPageApi, RestoreMode, RevertPreview, WorkflowAction } from '@/frontend/chat/api';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { UltrateamAction } from '@/shared/types/ultrateam';
import type { createActions } from './actions';
import { detailOf, isRefusal, problemOf, type Asking, type AskOptions } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core } from './core';
import type { Drafts } from './drafts';
import { findMessage, messageBeside, placeMessage } from './messagePages';
import type { SendingMessages } from './sending';
import type { ChatProblem, NewWords, WentBack } from './state';
import type { ChatWorkReader } from './work';

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  changes: Changes;
  chats: Chats;
  drafts: Drafts;
  sending: SendingMessages;
  actions: ReturnType<typeof createActions>;
  work: ChatWorkReader;
}

/** How somebody waits for something that is asked for until there is an answer. */
export interface Waiting extends Pick<AskOptions, 'onTrouble'> {
  /** The person does not want it any more. */
  signal?: AbortSignal;
}

/** What a person does with one place of a talk: leave a message out, go back to it, go on from it in another chat. */
export function createTalkActions({ api, asking, core, changes, chats, drafts, sending, actions, work }: Options) {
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

  const makeBranch = async (chatId: string, messageId: string, title: string, { signal, onTrouble }: Waiting) => {
    const id = uuid();
    const branch = await asking.until(() => {
      signal?.throwIfAborted();
      return api.branchChat(chatId, messageId, title, id);
    }, { isFinal: error => signal?.aborted || isRefusal(error), onTrouble });
    if (signal?.aborted) void actions.deleteChats([branch]);
    signal?.throwIfAborted();
    return branch;
  };

  const goBackSays = (operationId: string, chat: string, problem?: ChatProblem) =>
    core.setProblem('go-back', operationId, problem && { ...problem, chats: [chat] });

  const setWentBack = (change: (all: Map<string, WentBack>) => void) => {
    const all = new Map(core.state.getState().wentBack);
    change(all);
    core.setLocal({ wentBack: all });
    core.publish();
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
    /** `words` go from the talk into the message box, before the server is asked: no lost answer takes them away. */
    async goBack(
      chat: string,
      { messageId, previewId }: RevertPreview,
      mode: RestoreMode,
      words?: NewWords,
      onTrouble?: Waiting['onTrouble'],
    ) {
      const operationId = uuid();
      if (words) drafts.bringBack(chat, words);
      try {
        await asking.until(() => api.goBack(chat, messageId, previewId, mode, operationId), { isFinal: isRefusal, onTrouble });
      } catch (error) {
        if (words) drafts.takeAway(chat, words);
        throw error;
      }
      setWentBack(all => all.set(operationId, { chat, operationId, words }));
    },
    async undoGoBack(operationId: string) {
      const { chat, words } = core.state.getState().wentBack.get(operationId)!;
      goBackSays(operationId, chat);
      try {
        await asking.until(() => api.undoGoBack(chat, operationId), {
          isFinal: isRefusal,
          onTrouble: error => goBackSays(operationId, chat, error
            ? { key: 'chat.page.notSavedYet', detail: detailOf(error) }
            : undefined),
        });
      } catch (error) {
        goBackSays(operationId, chat, problemOf(error));
        return;
      }
      if (words) drafts.takeAway(chat, words);
      setWentBack(all => all.delete(operationId));
    },
    /** The person does not want to undo it. */
    keepGoneBack: (operationId: string) => setWentBack(all => all.delete(operationId)),
    /** With another `answerer` the branch says itself when the server did not take them. */
    async branchChat(
      chatId: string,
      messageId: string,
      title: string,
      { answerer, ...waiting }: Waiting & { answerer?: ChatSetup['answerer'] } = {},
    ) {
      const setup = core.server.content(chatId)?.setup;
      const branch = await makeBranch(chatId, messageId, title, waiting);
      if (setup && answerer) void actions.changeSetup(branch, { ...setup, answerer }, 'chat.branch.otherNotTaken');
      return branch;
    },
    /** The changed message and its answer stand in a chat of their own. This one stays as it is. */
    async sendInBranch(chatId: string, messageId: string, words: NewWords, title: string, waiting: Waiting = {}) {
      const setup = core.server.content(chatId)?.setup;
      const message = { text: words.text, ...(words.files?.length ? { files: [...words.files] } : {}) };
      const last = await beside(chatId, messageId, 'before', ({ role, depth }) => role !== 'system' && !depth);
      waiting.signal?.throwIfAborted();
      if (last === undefined) {
        if (!setup) throw new Error('This chat is not loaded.');
        return sending.startBeside({ ...message, setup });
      }
      const branch = await makeBranch(chatId, last, title, waiting);
      sending.sendBeside(branch, { ...message, when: 'now' });
      return branch;
    },
    async askAnotherAi(chatId: string, messageId: string) {
      await api.askAnotherAi(chatId, messageId);
      await work.look(chatId, 'opinions');
    },
    async stopSecondOpinion(chatId: string, id: string) {
      await api.stopSecondOpinion(id);
      await work.look(chatId, 'opinions');
    },
    async actOnWorkflow(chatId: string, runId: string, action: WorkflowAction) {
      await api.actOnWorkflow(chatId, runId, action);
      await work.look(chatId, 'workflows');
    },
    async actOnTeam(chatId: string, teamId: string, action: UltrateamAction) {
      await api.actOnTeam(teamId, action);
      await work.look(chatId, 'teams');
    },
  };
}
