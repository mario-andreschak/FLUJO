import omit from 'lodash/omit';
import { v4 as uuid } from 'uuid';
import type { ChatPageApi, MessagePatch } from '@/frontend/chat/api';
import type { ChatSetup, ConversationListItem, FileReference, SendMessage } from '@/shared/types/chatPage';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { detailOf, isGone, isRefusal, statusOf, type Asking } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core, OwnChange } from './core';
import type { DeviceStorage, UnsentMessage } from './deviceStorage';
import type { Drafts } from './drafts';
import type { Lanes } from './lanes';
import { withWords } from './mentions';
import { findMessage } from './messagePages';
import { NEW_CHAT, type ChatContent, type ChatDraft, type ChatProblem, type DraftFile, type OwnMessage } from './state';
import { FileNotUploaded, type Uploads } from './uploads';

/** The text and the files as they stand in the box: with names, and also with files that are still on their way. */
export type MessageToSend =
  & Pick<SendMessage, 'text' | 'when' | 'appContexts'>
  & Partial<Pick<ChatDraft, 'mentions' | 'files' | 'skills'>>;
export type FirstMessage = Omit<MessageToSend, 'when'> & { setup: ChatSetup };

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  changes: Changes;
  lanes: Lanes;
  device: DeviceStorage;
  drafts: Drafts;
  uploads: Uploads;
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

function referenceOf({ reference, id, name, size, type }: DraftFile): FileReference {
  return reference ?? { id, name, size, mimeType: type };
}

function draftFileOf(reference: FileReference): DraftFile {
  const { id, name, size = 0, mimeType: type = '' } = reference;
  return { id, name, size, type, reference };
}

function withOwnMessage(content: ChatContent | undefined, { message, shown }: Sending): ChatContent {
  const chat = content ?? { ...nothingLoaded, setup: message.setup };
  return { ...chat, outbox: [...chat.outbox.filter(entry => entry.clientId !== shown.clientId), shown] };
}

/**
 * Messages of this person on their way to the server. A message is kept on this device before the first request and
 * until the server has it, so it survives a reload. The messages of one chat go out one after the other.
 */
export function createSending({ api, asking, core, changes, lanes, device, drafts, uploads, chats }: Options) {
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

  const runOf = (chatId: string) => core.state.getState().chats.get(chatId)?.run?.id ?? null;

  /** What the server has of a chat. */
  const isPlaced = (chatId: string, clientId: string) => {
    const content = core.server.content(chatId);
    return content !== undefined
      && (findMessage(content.pages, clientId) !== undefined || content.outbox.some(entry => entry.clientId === clientId));
  };

  /** When this does not work, the message is sent again after a reload, and the server knows that it has it. */
  const forgotten = (clientId: string) => device.dropUnsent(clientId).catch(() => undefined);

  const dropped = ({ clientId, files = [] }: UnsentMessage) => {
    uploads.drop(files);
    return forgotten(clientId);
  };

  /** Its files stand in a box now. */
  const movedToBox = async ({ clientId, files = [] }: UnsentMessage) => {
    await uploads.hold(files);
    await forgotten(clientId);
  };

  const save = (message: UnsentMessage, draftOf?: string) => device.putUnsent(message, draftOf, uploads.bytes);

  const show = (message: UnsentMessage, asked: boolean): Sending => {
    const { chat, clientId, text, files, when, into, createdAt, refused } = message;
    const sending: Sending = {
      message,
      asked,
      shown: {
        clientId,
        text,
        files: files?.map(referenceOf),
        when,
        into,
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
    const files = await Promise.all((sending.message.files ?? [])
      .map(async file => ({ ...file, reference: await uploads.bring(file) })));
    sending.message = { ...sending.message, files };
    const message: SendMessage = {
      ...omit(sending.message, 'chat', 'createdAt', 'refused', 'chatDeletedAt', 'files', 'into'),
      ...(files.length ? { files: files.map(({ reference }) => reference) } : {}),
      skills: sending.message.skills?.map(({ key }) => key),
    };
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
    await dropped(sending.message);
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
        const files = await uploads.anew(sending.message.files ?? []);
        if (!isWanted(sending)) return;
        if (files.length) sending.message = { ...sending.message, files };
        sending.asked = false;
        const detail = detailOf(error);
        if (error instanceof FileNotUploaded) holdBack(sending, { key: 'chat.page.fileOfMessageMissing', detail });
        else if (isGone(error)) holdBack(sending, { key: 'chat.page.messageToDeletedChat', detail }, Date.now());
        else holdBack(sending, { key: 'chat.page.messageRefused', detail });
        await kept(save(sending.message));
      }
    });
  };

  const firstMessage = (chatId: string) => messagesTo(chatId).find(({ message }) => message.setup !== undefined)?.message;

  const send = (box: string, chat: string, given: MessageToSend & { setup?: ChatSetup }) => {
    const { text, mentions, skills, ...rest } = given;
    const message: UnsentMessage = {
      ...rest,
      ...(skills?.length ? { skills } : {}),
      text: withWords(text, mentions),
      clientId: uuid(),
      chat,
      into: runOf(chat),
      createdAt: drafts.empty(box),
    };
    const sending = show(message, false);
    core.publish();
    void deliver(sending, save(message, box).catch((error: unknown) => {
      drafts.saveAgain(box);
      throw error;
    }));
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
    id: chatId,
    refused: 'chat.page.marksNotSaved',
    refusedWith: { 409: 'chat.page.messageAlreadyDelivered' },
  });

  /** The message leaves the talk. What the server may have of it is taken out there too. False when it stays. */
  const takeOut = async (chatId: string, clientId: string, forget = dropped): Promise<boolean> => {
    const sending = onTheirWay.get(clientId);
    if (sending) {
      letGo(sending);
      core.publish();
      void forget(sending.message);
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
      id: chatId,
      refused: 'chat.page.marksNotSaved',
      refusedWith: { 409: 'chat.page.messageAlreadyDelivered' },
      whenGone: sending && { at: {} },
    });
    return answer !== undefined || !isPlaced(chatId, clientId);
  };

  return {
    firstMessage,
    /** A message that was held back here is with the server after all: what the server has of it counts. */
    letArrivedGo() {
      for (const sending of [...onTheirWay.values()]) {
        const { chat, clientId, refused } = sending.message;
        if (!refused || !isPlaced(chat, clientId)) continue;
        letGo(sending);
        void dropped(sending.message);
      }
    },
    /** As long as the server may not have a chat, what is asked about it waits for the message that makes it. */
    behindFirstMessage: (chatId: string) => firstMessage(chatId) ? [workLane(chatId)] : [],
    /** The person deletes the chat: what is on its way to it stays here and does not start by itself again. */
    chatDeleted(chatId: string, chatDeletedAt: number) {
      for (const sending of messagesTo(chatId)) {
        holdBack(sending, sending.message.refused ?? { key: 'chat.page.messageToDeletedChat' }, chatDeletedAt);
        void uploads.hold(sending.message.files ?? []);
        void forgotten(sending.message.clientId);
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
      for (const { message } of messagesTo(chatId)) void kept(save(message));
    },
    /** Makes a chat with this message, which was written in the box of the new chat. Returns the id of the chat. */
    start(message: FirstMessage): string {
      const chat = uuid();
      send(NEW_CHAT, chat, { ...message, when: 'now' });
      return chat;
    },
    send(chatId: string, message: MessageToSend) {
      send(chatId, chatId, { ...message, setup: firstMessage(chatId)?.setup });
    },
    /** Waits for the messages on their way. False when the message that makes the chat was refused. */
    async isWithServer(chatId: string): Promise<boolean> {
      await lanes.idle([workLane(chatId)]);
      return firstMessage(chatId) === undefined;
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
      uploads.drop(sending.message.files ?? []);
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
      const into = runOf(chatId);
      sending.message = { ...sending.message, refused: undefined, into };
      showAgain(sending, { state: 'sending', problem: undefined, into });
      core.publish();
      await deliver(sending, save(sending.message));
    },
    change,
    takeOut: (chatId: string, clientId: string) => takeOut(chatId, clientId),
    /**
     * Brings a message back into the box, in front of what stands there. It is there at once: the person writes on
     * while the server is asked, and only when the agent has the message already it leaves the box again. Returns the
     * box it is in: the one of the new chat when this message would have made its chat.
     */
    async edit(chatId: string, clientId: string): Promise<string | undefined> {
      const own = onTheirWay.get(clientId)?.message;
      const entry = core.state.getState().chats.get(chatId)?.outbox.find(item => item.clientId === clientId);
      const message = own ?? (entry && { ...entry, files: entry.files?.map(draftFileOf), skills: undefined, setup: undefined });
      if (!message) return undefined;
      const others = messagesTo(chatId).filter(sending => sending.message.clientId !== clientId);
      const isNeverMade = message.setup !== undefined && !core.server.content(chatId)
        && !others.some(sending => sending.message.setup);
      const box = isNeverMade ? NEW_CHAT : chatId;
      const written = {
        words: message.text,
        files: message.files,
        skills: message.skills,
        setup: isNeverMade ? message.setup : undefined,
      };
      if (isNeverMade) drafts.move(chatId, box);
      drafts.putInFront(box, written);
      void takeOut(chatId, clientId, movedToBox).then(isOut => {
        if (!isOut) drafts.takeFromFront(box, written);
      });
      return box;
    },
  };
}

export type SendingMessages = ReturnType<typeof createSending>;
