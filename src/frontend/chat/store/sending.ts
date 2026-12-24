import omit from 'lodash/omit';
import { v4 as uuid } from 'uuid';
import type { ChatPageApi, MessagePatch } from '@/frontend/chat/api';
import type { ChatSetup, ConversationListItem, SendMessage } from '@/shared/types/chatPage';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { detailOf, isGone, isRefusal, statusOf, type Asking } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core, OwnChange } from './core';
import type { DeviceStorage, UnsentMessage } from './deviceStorage';
import type { Drafts } from './drafts';
import type { Lanes } from './lanes';
import { findMessage } from './messagePages';
import { NEW_CHAT, type ChatContent, type ChatProblem, type OwnMessage } from './state';

export type MessageToSend = Omit<SendMessage, 'clientId' | 'setup'>;
export type FirstMessage = Omit<MessageToSend, 'when'> & { setup: ChatSetup };

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  changes: Changes;
  lanes: Lanes;
  device: DeviceStorage;
  drafts: Drafts;
  chats: Chats;
}

interface Sending {
  /** With `refused` it stays here until the person says what happens with it. */
  message: UnsentMessage;
  shown: OwnMessage;
  change: OwnChange;
  /** It may be with the server, although there was no answer. */
  asked: boolean;
}

const nothingLoaded: ChatContent = { pages: [], outbox: [] };

export const workLane = (chatId: string) => `work:${chatId}`;
export const lifeLane = (chatId: string) => `life:${chatId}`;

function rowOfNewChat({ chat, text, createdAt, refused, chatDeletedAt }: UnsentMessage): ConversationListItem {
  return {
    id: chat,
    title: buildConversationTitle(text),
    flowId: null,
    createdAt,
    updatedAt: createdAt,
    lastUserMessageAt: createdAt,
    status: refused ? 'error' : 'running',
    source: 'chat',
    ...(chatDeletedAt === undefined ? {} : { deletedAt: chatDeletedAt }),
  };
}

function withOwnMessage(content: ChatContent | undefined, { message, shown }: Sending): ChatContent {
  const chat = content ?? { ...nothingLoaded, setup: message.setup };
  return { ...chat, outbox: [...chat.outbox.filter(entry => entry.clientId !== shown.clientId), shown] };
}

/**
 * Messages of this person on their way to the server. A message is kept on this device before the first request and
 * until the server has it, so it survives a reload. The messages of one chat go out one after the other.
 */
export function createSending({ api, asking, core, changes, lanes, device, drafts, chats }: Options) {
  const onTheirWay = new Map<string, Sending>();
  const messagesTo = (chatId: string) => [...onTheirWay.values()].filter(({ message }) => message.chat === chatId);
  const isWanted = ({ message }: Sending) => onTheirWay.has(message.clientId) && !message.refused;

  const kept = async (work: Promise<void>) => {
    try {
      await work;
      core.setProblem('device', undefined, undefined);
    } catch (error) {
      core.setProblem('device', undefined, { key: 'chat.page.onlyInThisWindow', detail: detailOf(error) });
    }
  };

  /** When this does not work, the message is sent again after a reload, and the server knows that it has it. */
  const dropped = (clientId: string) => device.dropUnsent(clientId).catch(() => undefined);

  const show = (message: UnsentMessage, asked: boolean): Sending => {
    const { chat, clientId, text, files, when, createdAt, refused } = message;
    const sending: Sending = {
      message,
      asked,
      shown: {
        clientId,
        text,
        files,
        when,
        acceptedAt: createdAt,
        ...(refused ? { state: 'failed', problem: refused } : { state: 'sending' }),
      },
      change: {
        chats: new Set([chat]),
        content: content => withOwnMessage(content, sending),
        ...(message.setup ? { row: row => row ?? rowOfNewChat(sending.message) } : {}),
      },
    };
    onTheirWay.set(clientId, sending);
    core.addChange(sending.change);
    return sending;
  };

  const showAgain = (sending: Sending, shown: Partial<OwnMessage>) => {
    sending.shown = { ...sending.shown, ...shown };
    core.touchChange(sending.change);
  };

  const letGo = (sending: Sending) => {
    onTheirWay.delete(sending.message.clientId);
    core.dropChange(sending.change);
  };

  const holdBack = (sending: Sending, problem: ChatProblem, chatDeletedAt?: number) => {
    sending.message = { ...sending.message, refused: problem, chatDeletedAt };
    showAgain(sending, { state: 'failed', problem });
  };

  const ask = async (sending: Sending) => {
    const { chat } = sending.message;
    const message = omit(sending.message, 'chat', 'createdAt', 'refused', 'chatDeletedAt');
    let reached = changes.mark([chat]);
    const { entry, at } = await asking.until(() => {
      if (!isWanted(sending)) throw new Error('Taken back');
      sending.asked = true;
      reached = changes.mark([chat]);
      return api.sendMessage(chat, message);
    }, {
      isFinal: error => !isWanted(sending) || (isRefusal(error) && statusOf(error) !== 500),
      onTrouble: error => showAgain(sending, {
        problem: error ? { key: 'chat.page.notSentYet', detail: detailOf(error) } : undefined,
      }),
    });
    if (!onTheirWay.delete(message.clientId)) return;
    showAgain(sending, { ...entry, problem: undefined });
    chats.isThere(chat);
    changes.settleWhen(sending.change, () => reached(at));
    core.setProblem('device', undefined, undefined);
    await dropped(message.clientId);
  };

  const deliver = (sending: Sending, keeping: Promise<void>) => {
    const { chat } = sending.message;
    const restored = lanes.idle([lifeLane(chat)]);
    return lanes.run([workLane(chat)], async () => {
      await kept(keeping);
      await restored;
      if (!isWanted(sending)) return;
      try {
        await ask(sending);
      } catch (error) {
        if (!isWanted(sending)) return;
        sending.asked = false;
        const detail = detailOf(error);
        if (isGone(error)) holdBack(sending, { key: 'chat.page.messageToDeletedChat', detail }, Date.now());
        else holdBack(sending, { key: 'chat.page.messageRefused', detail });
        await kept(device.putUnsent(sending.message));
      }
    });
  };

  const firstMessage = (chatId: string) => messagesTo(chatId).find(({ message }) => message.setup !== undefined)?.message;

  /** `box`: where the message was written. It is empty then. */
  const send = (chat: string, given: Omit<SendMessage, 'clientId'>, box?: string) => {
    const createdAt = box === undefined ? Date.now() : drafts.empty(box);
    const message: UnsentMessage = { ...given, clientId: uuid(), chat, createdAt };
    const sending = show(message, false);
    core.publish();
    void deliver(sending, device.putUnsent(message, box).catch((error: unknown) => {
      if (box !== undefined) drafts.saveAgain(box);
      throw error;
    }));
  };

  const start = (message: FirstMessage, box?: string) => {
    const chat = uuid();
    send(chat, { ...message, when: 'now' }, box);
    return chat;
  };

  const change = (chatId: string, clientId: string, patch: MessagePatch) => changes.make({
    chats: new Set([chatId]),
    content: content => content && {
      ...content,
      outbox: content.outbox.map(entry => entry.clientId === clientId ? { ...entry, ...patch } : entry),
    },
    lanes: [workLane(chatId)],
    request: () => api.patchMessage(chatId, clientId, patch),
    about: 'message',
    id: clientId,
    refused: 'chat.page.marksNotSaved',
    refusedWith: { 409: 'chat.page.messageAlreadyDelivered' },
  });

  /** The message leaves the talk. What the server may have of it is taken out there too. */
  const takeOut = async (chatId: string, clientId: string) => {
    const sending = onTheirWay.get(clientId);
    if (sending) {
      letGo(sending);
      core.publish();
      void dropped(clientId);
      if (!sending.asked) return true;
    }
    const answer = await changes.make({
      chats: new Set([chatId]),
      content: content => content && {
        ...content,
        outbox: content.outbox.filter(entry => entry.clientId !== clientId),
      },
      lanes: [workLane(chatId)],
      request: () => api.deleteMessage(chatId, clientId),
      about: 'message',
      id: clientId,
      refused: 'chat.page.marksNotSaved',
      refusedWith: { 409: 'chat.page.messageAlreadyDelivered' },
      whenGone: sending && { at: {} },
    });
    return answer !== undefined || sending !== undefined;
  };

  return {
    firstMessage,
    /** A message that was held back here is with the server after all: what the server has of it counts. */
    letArrivedGo() {
      for (const sending of [...onTheirWay.values()]) {
        const { chat, clientId, refused } = sending.message;
        const content = refused && core.server.content(chat);
        if (!content) continue;
        if (findMessage(content.pages, clientId) || content.outbox.some(entry => entry.clientId === clientId)) {
          letGo(sending);
          void dropped(clientId);
        }
      }
    },
    /** As long as the server may not have a chat, what is asked about it waits for the message that makes it. */
    behindFirstMessage: (chatId: string) => firstMessage(chatId) ? [workLane(chatId)] : [],
    /** The person deletes the chat: what is on its way to it stays here and does not start by itself again. */
    chatDeleted(chatId: string, chatDeletedAt: number) {
      for (const sending of messagesTo(chatId)) {
        holdBack(sending, sending.message.refused ?? { key: 'chat.page.messageToDeletedChat' }, chatDeletedAt);
        void dropped(sending.message.clientId);
      }
    },
    /** The chat is there again, also one the server never had. */
    chatIsBack(chatId: string) {
      for (const sending of messagesTo(chatId)) {
        sending.message = { ...sending.message, chatDeletedAt: undefined };
        showAgain(sending, {});
      }
    },
    /** The device forgot them with the chat. */
    saveAgain(chatId: string) {
      for (const { message } of messagesTo(chatId)) void kept(device.putUnsent(message));
    },
    /** Makes a chat with this message, which was written in the box of the new chat. Returns the id of the chat. */
    start: (message: FirstMessage) => start(message, NEW_CHAT),
    /** Makes a chat with a message that was written elsewhere. What stands in the box of the new chat stays there. */
    startBeside: (message: FirstMessage) => start(message),
    send(chatId: string, message: MessageToSend) {
      send(chatId, { ...message, setup: firstMessage(chatId)?.setup }, chatId);
    },
    /** Sends what was not written in the message box, such as the words of an app. The box keeps what stands in it. */
    sendBeside(chatId: string, message: MessageToSend) {
      send(chatId, { ...message, setup: firstMessage(chatId)?.setup });
    },
    /** Messages from before a reload. */
    goOn(unsent: readonly UnsentMessage[]) {
      for (const message of [...unsent].sort((left, right) => left.createdAt - right.createdAt)) {
        if (onTheirWay.has(message.clientId)) continue;
        const sending = show(message, !message.refused);
        if (!message.refused) void deliver(sending, Promise.resolve());
      }
    },
    /** Another window of this device brought the message to the server, or took it back. */
    takeNews(clientId: string) {
      const sending = onTheirWay.get(clientId);
      if (!sending) return;
      letGo(sending);
      chats.isThere(sending.message.chat);
    },
    async tryAgain(chatId: string, clientId: string) {
      const sending = onTheirWay.get(clientId);
      if (!sending) {
        await change(chatId, clientId, { when: 'now' });
        return;
      }
      if (!sending.message.refused) {
        asking.wake();
        return;
      }
      sending.message = { ...sending.message, refused: undefined };
      showAgain(sending, { state: 'sending', problem: undefined });
      core.publish();
      await deliver(sending, device.putUnsent(sending.message));
    },
    change,
    takeOut,
    /**
     * Brings a message back into the box, in front of what stands there. Returns the box it is in: the one of the new
     * chat when this message would have made its chat.
     */
    async edit(chatId: string, clientId: string): Promise<string | undefined> {
      const message = onTheirWay.get(clientId)?.message
        ?? core.state.getState().chats.get(chatId)?.outbox.find(entry => entry.clientId === clientId);
      if (!message) return undefined;
      const setup = 'setup' in message ? message.setup : undefined;
      if (!await takeOut(chatId, clientId)) return undefined;
      const box = setup && !firstMessage(chatId) && !core.server.content(chatId) ? NEW_CHAT : chatId;
      drafts.bringBack(box, message, setup);
      return box;
    },
  };
}

export type SendingMessages = ReturnType<typeof createSending>;
