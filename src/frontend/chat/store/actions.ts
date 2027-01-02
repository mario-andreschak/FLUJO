import { v4 as uuid } from 'uuid';
import difference from 'lodash/difference';
import isEqual from 'lodash/isEqual';
import isNull from 'lodash/isNull';
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import pickBy from 'lodash/pickBy';
import type { ChatPageApi } from '@/frontend/chat/api';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { reasonOfAll } from '@/frontend/utils/request';
import {
  chatNewsAt,
  chatOfEnd,
  isInChatList,
  isUnread,
  matterOfEnd,
  type ChangeAnswer,
  type ChangedPlaces,
  type ChatListQuery,
  type ChatMarks,
  type ChatRun,
  type ChatSetup,
  type ConversationListItem,
  type Matter,
  type MatterAnswer,
  type MatterOptions,
  type StopChat,
} from '@/shared/types/chatPage';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { detailOf, isRefusal, type Asking } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core, OwnChange } from './core';
import type { DeviceStorage } from './deviceStorage';
import type { Drafts } from './drafts';
import { afterAnswerToEnd } from './endedChat';
import type { Lanes } from './lanes';
import type { ChatListCopy } from './list';
import { lifeLane, workLane, type SendingMessages } from './sending';
import type { ChatContent } from './state';
import type { Undos } from './undo';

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
  list: ChatListCopy;
  undos: Undos;
}

function withMarks(row: ConversationListItem, marks: ChatMarks): ConversationListItem {
  const given = pickBy(marks, value => value !== undefined);
  return omit({ ...row, ...given }, Object.keys(pickBy(given, isNull))) as ConversationListItem;
}

/** The messages of the person that the agent works on or is about to get. */
function messagesAtWork({ outbox, pages }: ChatContent): string[] {
  const last = pages.at(-1)?.messages.findLast(message => isFromPerson(message) && !message.depth);
  return [
    ...(last ? [last.id] : []),
    ...outbox.filter(({ state, when }) => state !== 'failed' && !(state === 'waiting' && when === 'after'))
      .map(({ clientId }) => clientId),
  ];
}

/** What a person does with whole chats. Each of these shows at once and is taken back only when the server says no. */
export function createActions({ api, asking, core, changes, chats, lanes, device, drafts, list, sending, undos }: Options) {
  const nameOf = (chatIds: readonly string[]) => chatIds.length === 1 ? chatIds[0] : '';

  const lanesOf = (matterId: string, endedChat?: string) => [`matter:${matterId}`, ...(endedChat === undefined ? [] : [workLane(endedChat)])];

  const offerToPutBack = ({ id, chat, options }: Matter, { automations, agents, ais = [] }: ChangedPlaces, given: MatterAnswer) => {
    const name = (options as MatterOptions['missing']).others.find(other => other.id === given.value)?.name ?? '';
    undos.offer({
      says: ({ t, formatList }) => t('chat.missing.changedTo', { name, places: formatList([...ais, ...automations, ...agents]) }),
      undo: () => void changes.make({
        chats: new Set(),
        lanes: lanesOf(id),
        request: () => api.answerMatter(id, { action: 'put-back' }),
        about: 'matter',
        id,
        saidIn: [chat],
        refused: 'chat.missing.notUndone',
      }),
    });
  };

  const mark = async (chatIds: readonly string[], marks: ChatMarks, byItself?: true) => {
    const answer = await changes.make({
      chats: new Set(chatIds),
      row: row => row && withMarks(row, marks),
      lanes: chatIds.flatMap(id => [`marks:${id}`, ...sending.behindFirstMessage(id)]),
      sets: Object.keys(marks),
      request: chats => api.markChats(chats, marks),
      about: 'marks',
      id: nameOf(chatIds),
      refused: 'chat.page.marksNotSaved',
      byItself,
    });
    return answer ? [] : chatIds;
  };

  const throwAway = async (chatIds: readonly string[], request: () => Promise<ChangeAnswer>) => {
    const answer = await changes.make({
      chats: new Set(chatIds),
      row: () => undefined,
      lanes: chatIds.map(lifeLane),
      request,
      about: 'delete',
      id: '',
      refused: 'chat.page.notDeleted',
    });
    if (answer) list.reset();
  };

  return {
    /** Returns the chats for which the server said no. */
    markChats: (chatIds: readonly string[], marks: ChatMarks) => mark(chatIds, marks),
    async markSeen(chatId: string) {
      const row = core.state.getState().rows.get(chatId);
      if (row && isUnread(row)) await mark([chatId], { seenAt: chatNewsAt(row) }, true);
    },
    async renameChat(chatId: string, title: string) {
      await changes.make({
        chats: new Set([chatId]),
        row: row => row && { ...row, title },
        lanes: [`title:${chatId}`, ...sending.behindFirstMessage(chatId)],
        sets: ['title'],
        request: () => api.renameChat(chatId, title),
        about: 'rename',
        id: chatId,
        refused: 'chat.page.nameNotSaved',
      });
    },
    /** Whether the server took it. When it did not, the old setup is back. */
    async changeSetup(chatId: string, setup: ChatSetup, refused: TranslationKey = 'chat.page.setupNotSaved'): Promise<boolean> {
      const answer = await changes.make({
        chats: new Set([chatId]),
        content: content => content && { ...content, setup },
        lanes: [workLane(chatId)],
        sets: ['setup'],
        request: () => api.changeSetup(chatId, setup),
        about: 'setup',
        id: chatId,
        refused,
      });
      return answer !== undefined;
    },
    /** Behind the changes of the setup that are still on their way. */
    saveAsAgent: (chatId: string, creationId: string, name: string) =>
      lanes.run([workLane(chatId)], () => api.saveAsAgent(chatId, creationId, name)),
    /** Returns the chats the server keeps. */
    async deleteChats(chatIds: readonly string[]): Promise<readonly string[]> {
      const deletedAt = Date.now();
      for (const chatId of chatIds) sending.chatDeleted(chatId, deletedAt);
      const answer = await changes.make({
        chats: new Set(chatIds),
        row: row => row && { ...row, deletedAt },
        lanes: chatIds.flatMap(id => [lifeLane(id), ...sending.behindFirstMessage(id)]),
        sets: ['deletedAt'],
        request: chats => api.deleteChats(chats),
        about: 'delete',
        id: nameOf(chatIds),
        refused: 'chat.page.notDeleted',
      });
      const kept = answer ? answer.kept.map(({ id }) => id) : chatIds;
      for (const chatId of kept) {
        sending.chatIsBack(chatId);
        sending.saveAgain(chatId);
      }
      if (!answer) return kept;
      if (kept.length) {
        core.setProblem('delete', nameOf(kept), { key: 'chat.page.notDeleted', detail: reasonOfAll(answer.kept.map(({ reason, code }) => ({ error: reason, code }))) });
      }
      await device.forgetChats(difference(chatIds, kept), deletedAt).catch(() => undefined);
      return kept;
    },
    async restoreChats(chatIds: readonly string[]) {
      const allOf = (ids: readonly string[]) => [...new Set(ids.flatMap(id => [
        id, ...(core.state.getState().rows.get(id)?.versions?.map(version => version.chat) ?? []),
      ]))];
      allOf(chatIds).forEach(sending.chatIsBack);
      const answer = await changes.make({
        chats: new Set(chatIds),
        row: row => row && omit(row, 'deletedAt'),
        lanes: chatIds.map(lifeLane),
        sets: ['deletedAt'],
        request: chats => api.restoreChats(chats),
        about: 'restore',
        id: nameOf(chatIds),
        refused: 'chat.page.notRestored',
        whenGone: chatIds.some(sending.firstMessage) ? { at: {} } : undefined,
      });
      if (!answer) return;
      for (const chatId of allOf(chatIds)) {
        chats.isBack(chatId);
        drafts.saveAgain(chatId);
        sending.saveAgain(chatId);
      }
    },
    /** Deletes the deleted chats that fit for good, also those that are not loaded here. */
    emptyTrash(query: ChatListQuery) {
      const fits = (row: ConversationListItem) => isInChatList(row, { ...query, view: 'deleted' });
      const deleted = [...core.state.getState().rows.values()].filter(fits).map(row => row.id);
      return throwAway(deleted, () => api.emptyTrash(query));
    },
    deleteForGood: (chatIds: readonly string[]) => throwAway(chatIds, () => api.deleteForGood(chatIds)),
    /** Makes a chat with the same talk and returns its id. */
    async copyChat(chatId: string): Promise<string | undefined> {
      const say = (key?: TranslationKey, error?: unknown) =>
        core.setProblem('copy', chatId, key ? { key, detail: detailOf(error) } : undefined);
      const copying: OwnChange = { chats: new Set([chatId]), doing: 'copying' };
      say();
      core.addChange(copying);
      core.publish();
      try {
        const waiting = {
          isFinal: isRefusal,
          onTrouble: (error?: unknown) => say(error ? 'chat.page.messagesNotLoadedYet' : undefined, error),
        };
        const last = (await asking.until(() => api.messages(chatId, { limit: 1 }), waiting)).messages.at(-1);
        const id = uuid();
        if (last) return await asking.until(() => api.branchChat(chatId, last.id, id), waiting);
        say('chat.page.nothingToCopy');
      } catch (error) {
        say('chat.page.notCopied', error);
      } finally {
        core.dropChange(copying);
      }
      return undefined;
    },
    /**
     * Ends the work the person sees, and the work on a message that is still on its way. Stop never waits in line: with
     * such a message the server is asked at once and again behind it. Only the talk of the opened chat follows its work;
     * of the others the row knows it, so it is the list that has to be new enough and not the talk.
     */
    async stopChat(chatId: string, runId?: string) {
      const { rows, chats: shown } = core.state.getState();
      const content = shown.get(chatId);
      const row = rows.get(chatId);
      const isOpened = () => core.openedChat() === chatId;
      const work: StopChat = {
        run: (isOpened() ? content?.run?.id : undefined) ?? row?.run ?? runId,
        messages: content ? messagesAtWork(content) : [],
      };
      const request = async () => ({ at: omit((await api.stopChat(chatId, work)).at, 'chat') });
      if (lanes.isBusy(workLane(chatId))) {
        asking.until(request, { isFinal: isRefusal }).catch(() => undefined);
      }
      const isMeant = (run: ChatRun | undefined) => run !== undefined && (work.run === undefined || run.id === work.run);
      const answer = await changes.make({
        chats: new Set([chatId]),
        content: now => now && isMeant(now.run) ? { ...now, stopping: true } : now,
        doing: 'stopping',
        lanes: [workLane(chatId)],
        request,
        about: 'stop',
        id: chatId,
        notYet: 'chat.page.notStoppedYet',
        refused: 'chat.page.notStopped',
        isIn: () => work.run === undefined
          || (!(isOpened() && isMeant(core.server.content(chatId)?.run)) && core.server.row(chatId)?.run !== work.run),
      });
      if (answer && row?.parentConversationId) await list.helpersOf(row.parentConversationId);
    },
    /** Several chats that could not finish begin again. `refused`: those for which the server said no. */
    beginAgain(chatIds: readonly string[]) {
      const failed = core.state.getState().rows;
      const answers = new Map(chatIds.map(chatId => [chatId, uuid()]));
      const say = async (chatId: string, action: 'retry' | 'take-back') => {
        const matterId = matterOfEnd(chatId);
        const answer = { action, id: answers.get(chatId)! };
        const isTaken = await changes.make({
          chats: new Set([chatId]),
          ...(action === 'retry' ? afterAnswerToEnd(matterId, answer)
            : { row: (row: ConversationListItem | undefined) => row && { ...failed.get(chatId)!, ...pick(row, 'pinned', 'archivedAt', 'seenAt') } }),
          lanes: lanesOf(matterId, chatId),
          sets: ['again'],
          request: () => api.answerMatter(matterId, answer),
          about: 'again',
          id: chatId,
          refused: 'chat.list.staysAsItWas',
        });
        return isTaken ? [] : [chatId];
      };
      return {
        refused: Promise.all(chatIds.map(chatId => say(chatId, 'retry'))).then(refused => refused.flat()),
        takeBack: (begun: readonly string[]) => { for (const chatId of begun) void say(chatId, 'take-back'); },
      };
    },
    async answerMatter(matterId: string, answer: MatterAnswer) {
      const matter = core.server.matters().get(matterId);
      const ended = chatOfEnd(matterId);
      const given = ended === undefined ? answer : { ...answer, id: uuid() };
      const saidIn = [matter?.chat ?? ended, matter?.helper].filter(chat => chat !== undefined);
      const answeredAt = Date.now();
      const answered = await changes.make({
        chats: new Set(),
        ...afterAnswerToEnd(matterId, given),
        matter: matter => {
          if (matter.id !== matterId) return matter;
          return matter.machine && { ...matter, answeredAt };
        },
        lanes: lanesOf(matterId, ended),
        request: () => api.answerMatter(matterId, given),
        about: 'matter',
        id: matterId,
        saidIn,
        refused: 'chat.page.answerNotTaken',
        refusedWith: { 404: 'chat.page.nobodyWaits' },
      });
      const { answer: counted, by, changed } = answered ?? {};
      if (matter?.kind === 'missing' && changed) offerToPutBack(matter, changed, given);
      if (by) {
        core.setProblem('matter', matterId, { key: 'chat.page.answeredOn', values: { machine: by }, chats: saidIn });
      } else if (counted && !isEqual(counted, pick(JSON.parse(JSON.stringify(given)), Object.keys(counted)))) {
        core.setProblem('matter', matterId, { key: 'chat.page.answeredElsewhere', chats: saidIn });
      }
    },
  };
}
