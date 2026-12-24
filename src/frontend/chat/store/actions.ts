import isEqual from 'lodash/isEqual';
import isNull from 'lodash/isNull';
import omit from 'lodash/omit';
import pickBy from 'lodash/pickBy';
import type { ChatPageApi } from '@/frontend/chat/api';
import {
  chatNewsAt,
  isUnread,
  type ChatMarks,
  type ChatSetup,
  type ConversationListItem,
  type MatterAnswer,
} from '@/shared/types/chatPage';
import { detailOf, isRefusal, type Asking } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core } from './core';
import type { DeviceStorage } from './deviceStorage';
import type { Drafts } from './drafts';
import type { Lanes } from './lanes';
import type { ChatListCopy } from './list';
import { lifeLane, workLane } from './sending';

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  changes: Changes;
  chats: Chats;
  lanes: Lanes;
  device: DeviceStorage;
  drafts: Drafts;
  list: ChatListCopy;
}

function withMarks(row: ConversationListItem, marks: ChatMarks): ConversationListItem {
  const given = pickBy(marks, value => value !== undefined);
  return omit({ ...row, ...given }, Object.keys(pickBy(given, isNull))) as ConversationListItem;
}

/** What a person does with whole chats. Each of these shows at once and is taken back only when the server says no. */
export function createActions({ api, asking, core, changes, chats, lanes, device, drafts, list }: Options) {
  const nameOf = (chatIds: readonly string[]) => chatIds.length === 1 ? chatIds[0] : '';

  const markChats = async (chatIds: readonly string[], marks: ChatMarks) => {
    await changes.make({
      chats: new Set(chatIds),
      row: row => row && withMarks(row, marks),
      lanes: chatIds.map(id => `marks:${id}`),
      request: () => api.markChats(chatIds, marks),
      about: 'marks',
      id: nameOf(chatIds),
      refused: 'chat.page.marksNotSaved',
    });
  };

  return {
    markChats,
    async markSeen(chatId: string) {
      const row = core.state.getState().rows.get(chatId);
      if (row && isUnread(row)) await markChats([chatId], { seenAt: Math.max(Date.now(), chatNewsAt(row)) });
    },
    async renameChat(chatId: string, title: string) {
      await changes.make({
        chats: new Set([chatId]),
        row: row => row && { ...row, title },
        lanes: [`title:${chatId}`],
        request: () => api.renameChat(chatId, title),
        about: 'rename',
        id: chatId,
        refused: 'chat.page.nameNotSaved',
      });
    },
    async changeSetup(chatId: string, setup: ChatSetup) {
      await changes.make({
        chats: new Set([chatId]),
        content: content => content && { ...content, setup },
        lanes: [workLane(chatId)],
        request: () => api.changeSetup(chatId, setup),
        about: 'setup',
        id: chatId,
        refused: 'chat.page.setupNotSaved',
      });
    },
    async deleteChats(chatIds: readonly string[]) {
      const deletedAt = Date.now();
      const answer = await changes.make({
        chats: new Set(chatIds),
        row: row => row && { ...row, deletedAt },
        lanes: chatIds.map(lifeLane),
        request: () => api.deleteChats(chatIds),
        about: 'delete',
        id: nameOf(chatIds),
        refused: 'chat.page.notDeleted',
        goneIsFine: true,
      });
      if (answer) await device.forgetChats(chatIds, deletedAt).catch(() => undefined);
    },
    async restoreChats(chatIds: readonly string[]) {
      const answer = await changes.make({
        chats: new Set(chatIds),
        row: row => row && omit(row, 'deletedAt'),
        lanes: chatIds.map(lifeLane),
        request: () => api.restoreChats(chatIds),
        about: 'restore',
        id: nameOf(chatIds),
        refused: 'chat.page.notRestored',
      });
      if (!answer) return;
      for (const chatId of chatIds) {
        chats.isBack(chatId);
        drafts.saveAgain(chatId);
      }
    },
    /** Deletes all deleted chats for good, also those that are not loaded here. */
    async emptyTrash() {
      const deleted = [...core.state.getState().rows.values()].flatMap(row => row.deletedAt === undefined ? [] : row.id);
      const answer = await changes.make({
        chats: new Set(deleted),
        row: () => undefined,
        lanes: deleted.map(lifeLane),
        request: () => api.emptyTrash(),
        about: 'delete',
        id: '',
        refused: 'chat.page.notDeleted',
      });
      if (answer) list.copy.reset();
    },
    /**
     * Makes a chat with the same talk and returns its id. The server is asked once: a second request makes a second
     * copy.
     */
    async copyChat(chatId: string, title: string): Promise<string | undefined> {
      core.setProblem('copy', chatId, undefined);
      try {
        const { messages } = await asking.until(() => api.messages(chatId, { limit: 1 }), { isFinal: isRefusal });
        return (await api.copyChat(chatId, messages.at(-1)!.id, title)).conversationId;
      } catch (error) {
        core.setProblem('copy', chatId, { key: 'chat.page.notCopied', detail: detailOf(error) });
        return undefined;
      }
    },
    /** Stop never waits in line. When a message is still on its way, the chat is stopped again behind it. */
    async stopChat(chatId: string) {
      const runId = core.server.content(chatId)?.run?.id;
      if (lanes.isBusy(workLane(chatId))) {
        asking.until(() => api.stopChat(chatId), { isFinal: isRefusal }).catch(() => undefined);
      }
      await changes.make({
        chats: new Set([chatId]),
        content: content => content?.run ? { ...content, stopping: true } : content,
        lanes: [workLane(chatId)],
        request: () => api.stopChat(chatId),
        about: 'stop',
        id: chatId,
        refused: 'chat.page.notStopped',
        isIn: () => core.server.content(chatId)?.run?.id !== runId || runId === undefined,
      });
    },
    async answerMatter(matterId: string, given: MatterAnswer) {
      const answered = await changes.make({
        chats: new Set(),
        hidesMatter: matter => matter.id === matterId,
        lanes: [`matter:${matterId}`],
        request: () => api.answerMatter(matterId, given),
        about: 'matter',
        id: matterId,
        refused: 'chat.page.answerNotTaken',
      });
      if (answered && !isEqual(answered.answer, JSON.parse(JSON.stringify(given)))) {
        core.setProblem('matter', matterId, { key: 'chat.page.answeredElsewhere' });
      }
    },
  };
}
