import difference from 'lodash/difference';
import isEqual from 'lodash/isEqual';
import isNull from 'lodash/isNull';
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import pickBy from 'lodash/pickBy';
import type { ChatPageApi } from '@/frontend/chat/api';
import {
  chatNewsAt,
  isUnread,
  type ChatMarks,
  type ChatRun,
  type ChatSetup,
  type ConversationListItem,
  type MatterAnswer,
  type StopChat,
} from '@/shared/types/chatPage';
import { isRefusal, type Asking } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core } from './core';
import type { DeviceStorage } from './deviceStorage';
import type { Drafts } from './drafts';
import type { Lanes } from './lanes';
import { lifeLane, workLane, type SendingMessages } from './sending';
import type { ChatContent } from './state';

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  changes: Changes;
  chats: Chats;
  lanes: Lanes;
  device: DeviceStorage;
  drafts: Drafts;
  sending: SendingMessages;
}

function withMarks(row: ConversationListItem, marks: ChatMarks): ConversationListItem {
  const given = pickBy(marks, value => value !== undefined);
  return omit({ ...row, ...given }, Object.keys(pickBy(given, isNull))) as ConversationListItem;
}

/** The messages of the person that the agent works on or is about to get. */
function messagesAtWork({ outbox, pages }: ChatContent): string[] {
  const last = pages.at(-1)?.messages.findLast(({ role, depth }) => role === 'user' && !depth);
  return [
    ...(last ? [last.id] : []),
    ...outbox.filter(({ state, when }) => state !== 'failed' && !(state === 'waiting' && when === 'after'))
      .map(({ clientId }) => clientId),
  ];
}

/** What a person does with whole chats. Each of these shows at once and is taken back only when the server says no. */
export function createActions({ api, asking, core, changes, chats, lanes, device, drafts, sending }: Options) {
  const nameOf = (chatIds: readonly string[]) => chatIds.length === 1 ? chatIds[0] : '';

  const markChats = async (chatIds: readonly string[], marks: ChatMarks) => {
    await changes.make({
      chats: new Set(chatIds),
      row: row => row && withMarks(row, marks),
      lanes: chatIds.flatMap(id => [`marks:${id}`, ...sending.behindFirstMessage(id)]),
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
      if (row && isUnread(row)) await markChats([chatId], { seenAt: chatNewsAt(row) });
    },
    async renameChat(chatId: string, title: string) {
      await changes.make({
        chats: new Set([chatId]),
        row: row => row && { ...row, title },
        lanes: [`title:${chatId}`, ...sending.behindFirstMessage(chatId)],
        request: () => api.renameChat(chatId, title),
        about: 'rename',
        id: chatId,
        refused: 'chat.page.nameNotSaved',
      });
    },
    /** Whether the server took it. When it did not, the old setup is back. */
    async changeSetup(chatId: string, setup: ChatSetup, refused = 'chat.page.setupNotSaved'): Promise<boolean> {
      const answer = await changes.make({
        chats: new Set([chatId]),
        content: content => content && { ...content, setup },
        lanes: [workLane(chatId)],
        request: () => api.changeSetup(chatId, setup),
        about: 'setup',
        id: chatId,
        refused,
      });
      return answer !== undefined;
    },
    async deleteChats(chatIds: readonly string[]) {
      const deletedAt = Date.now();
      for (const chatId of chatIds) sending.chatDeleted(chatId, deletedAt);
      const answer = await changes.make({
        chats: new Set(chatIds),
        row: row => row && { ...row, deletedAt },
        lanes: chatIds.flatMap(id => [lifeLane(id), ...sending.behindFirstMessage(id)]),
        request: () => api.deleteChats(chatIds),
        about: 'delete',
        id: nameOf(chatIds),
        refused: 'chat.page.notDeleted',
      });
      const kept = answer ? answer.kept.map(({ id }) => id) : chatIds;
      for (const chatId of kept) {
        sending.chatIsBack(chatId);
        sending.saveAgain(chatId);
      }
      if (!answer) return;
      if (kept.length) {
        core.setProblem('delete', nameOf(kept), { key: 'chat.page.notDeleted', detail: answer.kept[0].reason });
      }
      await device.forgetChats(difference(chatIds, kept), deletedAt).catch(() => undefined);
    },
    async restoreChats(chatIds: readonly string[]) {
      chatIds.forEach(sending.chatIsBack);
      const answer = await changes.make({
        chats: new Set(chatIds),
        row: row => row && omit(row, 'deletedAt'),
        lanes: chatIds.map(lifeLane),
        request: () => api.restoreChats(chatIds),
        about: 'restore',
        id: nameOf(chatIds),
        refused: 'chat.page.notRestored',
        whenGone: chatIds.some(sending.firstMessage) ? { at: {} } : undefined,
      });
      if (!answer) return;
      for (const chatId of chatIds) {
        chats.isBack(chatId);
        drafts.saveAgain(chatId);
        sending.saveAgain(chatId);
      }
    },
    /**
     * Ends the work the person sees, and the work on a message that is still on its way. Stop never waits in line: with
     * such a message the server is asked at once and again behind it.
     */
    async stopChat(chatId: string) {
      const { rows, chats: shown } = core.state.getState();
      const content = shown.get(chatId);
      const work: StopChat = {
        run: content?.run?.id ?? rows.get(chatId)?.run,
        messages: content ? messagesAtWork(content) : [],
      };
      const request = () => api.stopChat(chatId, work);
      if (lanes.isBusy(workLane(chatId))) {
        asking.until(request, { isFinal: isRefusal }).catch(() => undefined);
      }
      const isMeant = (run: ChatRun | undefined) => run !== undefined && (work.run === undefined || run.id === work.run);
      await changes.make({
        chats: new Set([chatId]),
        content: now => now && isMeant(now.run) ? { ...now, stopping: true } : now,
        lanes: [workLane(chatId)],
        request,
        about: 'stop',
        id: chatId,
        refused: 'chat.page.notStopped',
        isIn: () => work.run === undefined || !isMeant(core.server.content(chatId)?.run),
      });
    },
    async answerMatter(matterId: string, given: MatterAnswer) {
      const matter = core.server.matters().get(matterId);
      const saidIn = [matter?.chat, matter?.helper].filter(chat => chat !== undefined);
      const answered = await changes.make({
        chats: new Set(),
        hidesMatter: matter => matter.id === matterId,
        lanes: [`matter:${matterId}`],
        request: () => api.answerMatter(matterId, given),
        about: 'matter',
        id: matterId,
        saidIn,
        refused: 'chat.page.answerNotTaken',
        refusedWith: { 404: 'chat.page.nobodyWaits' },
      });
      const { answer } = answered ?? {};
      if (answer && !isEqual(answer, pick(JSON.parse(JSON.stringify(given)), Object.keys(answer)))) {
        core.setProblem('matter', matterId, { key: 'chat.page.answeredElsewhere', chats: saidIn });
      }
    },
  };
}
