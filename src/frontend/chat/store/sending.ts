import omit from 'lodash/omit';
import { v4 as uuid } from 'uuid';
import type { ChatPageApi, MessagePatch } from '@/frontend/chat/api';
import type { ChatSetup, ConversationListItem, FileReference, SendMessage } from '@/shared/types/chatPage';
import { detailOf, isGone, isRefusal, statusOf, type Asking } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core, OwnChange } from './core';
import type { DeviceStorage, UnsentMessage } from './deviceStorage';
import { joinTexts, type Drafts } from './drafts';
import type { Lanes } from './lanes';
import { withNames, withWords } from './mentions';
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
  message: UnsentMessage;
  shown: OwnMessage;
  change: OwnChange;
  /** It may be with the server, although there was no answer. */
  asked: boolean;
}

const nothingLoaded: ChatContent = { pages: [], outbox: [] };

export const workLane = (chatId: string) => `work:${chatId}`;
export const lifeLane = (chatId: string) => `life:${chatId}`;

function rowOfNewChat({ chat, text, createdAt }: UnsentMessage): ConversationListItem {
  return {
    id: chat,
    title: withNames(text).text.trim().split('\n', 1)[0],
    flowId: null,
    createdAt,
    updatedAt: createdAt,
    lastUserMessageAt: createdAt,
    status: 'running',
    source: 'chat',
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

  const kept = async (work: Promise<void>) => {
    try {
      await work;
      core.setProblem('device', undefined, undefined);
    } catch (error) {
      core.setProblem('device', undefined, { key: 'chat.page.onlyInThisWindow', detail: detailOf(error) });
    }
  };

  /** When this does not work, the message is sent again after a reload, and the server knows that it has it. */
  const dropped = ({ clientId, files = [] }: UnsentMessage) => {
    uploads.drop(files);
    return device.dropUnsent(clientId).catch(() => undefined);
  };

  const show = (message: UnsentMessage, asked: boolean): Sending => {
    const { chat, clientId, text, files, when, createdAt, refused } = message;
    const sending: Sending = {
      message,
      asked,
      shown: {
        clientId,
        text,
        files: files?.map(referenceOf),
        when,
        acceptedAt: createdAt,
        ...(refused ? { state: 'failed', problem: refused } : { state: 'sending' }),
      },
      change: {
        chats: new Set([chat]),
        content: content => withOwnMessage(content, sending),
        ...(message.setup ? { row: row => row ?? rowOfNewChat(message) } : {}),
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

  /** Not any more when the person took the message out meanwhile. */
  const isWanted = ({ message }: Sending) => onTheirWay.has(message.clientId);

  const letGo = (sending: Sending) => {
    onTheirWay.delete(sending.message.clientId);
    core.dropChange(sending.change);
  };

  const refuse = async (sending: Sending, problem: ChatProblem) => {
    sending.message = { ...sending.message, refused: problem };
    showAgain(sending, { state: 'failed', problem });
    await kept(device.putUnsent(sending.message));
  };

  const ask = async (sending: Sending) => {
    const { chat } = sending.message;
    const files = await Promise.all((sending.message.files ?? [])
      .map(async file => ({ ...file, reference: await uploads.bring(file) })));
    sending.message = { ...sending.message, files };
    const message: SendMessage = {
      ...omit(sending.message, 'chat', 'createdAt', 'refused', 'files'),
      ...(files.length ? { files: files.map(({ reference }) => reference) } : {}),
    };
    let reached = changes.mark([chat]);
    const { entry, at } = await asking.until(() => {
      if (!isWanted(sending)) throw new Error('Taken out');
      sending.asked = true;
      reached = changes.mark([chat]);
      return api.sendMessage(chat, message);
    }, {
      isFinal: error => !isWanted(sending) || (isRefusal(error) && statusOf(error) !== 500),
      onTrouble: error => showAgain(sending, {
        problem: error ? { key: 'chat.page.notSentYet', detail: detailOf(error) } : undefined,
      }),
    });
    if (!isWanted(sending)) return;
    onTheirWay.delete(message.clientId);
    showAgain(sending, { ...entry, problem: undefined });
    chats.isThere(chat);
    changes.settleWhen(sending.change, () => reached(at));
    core.setProblem('device', undefined, undefined);
    await dropped(sending.message);
  };

  const deliver = (sending: Sending, keeping: Promise<void>) => lanes.run([workLane(sending.message.chat)], async () => {
    await kept(keeping);
    await lanes.idle([lifeLane(sending.message.chat)]);
    if (!isWanted(sending)) return;
    try {
      await ask(sending);
    } catch (error) {
      if (!isWanted(sending)) return;
      const key = error instanceof FileNotUploaded
        ? 'chat.page.fileOfMessageMissing'
        : isGone(error) ? 'chat.page.messageToDeletedChat' : 'chat.page.messageRefused';
      await refuse(sending, { key, detail: detailOf(error) });
    }
  });

  const firstMessage = (chatId: string) => [...onTheirWay.values()]
    .find(({ message }) => message.chat === chatId && message.setup !== undefined)?.message;

  const send = (box: string, chat: string, given: MessageToSend & { setup?: ChatSetup }) => {
    const { text, mentions, skills, ...rest } = given;
    const message: UnsentMessage = {
      ...rest,
      ...(skills?.length ? { skills: [...skills] } : {}),
      text: withWords(text, mentions),
      clientId: uuid(),
      chat,
      createdAt: drafts.empty(box),
    };
    const sending = show(message, false);
    core.publish();
    void deliver(sending, device.putUnsent(message, box));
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
    refused: 'chat.page.messageAlreadyDelivered',
  });

  /** The message leaves the talk. What the server may have of it is taken out there too. */
  const takeOut = async (chatId: string, clientId: string) => {
    const sending = onTheirWay.get(clientId);
    if (sending) {
      letGo(sending);
      core.publish();
      void dropped(sending.message);
      if (!sending.asked || sending.message.refused) return true;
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
      refused: 'chat.page.messageAlreadyDelivered',
      goneIsFine: sending !== undefined,
    });
    return answer !== undefined || sending !== undefined;
  };

  return {
    firstMessage,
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
        const sending = show(message, true);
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
      const own = onTheirWay.get(clientId)?.message;
      const entry = core.state.getState().chats.get(chatId)?.outbox.find(item => item.clientId === clientId);
      const message = own ?? (entry && { ...entry, files: entry.files?.map(draftFileOf), setup: undefined });
      if (!message) return undefined;
      const { files = [], setup } = message;
      const held = await uploads.bytesOf(files);
      if (!await takeOut(chatId, clientId)) return undefined;
      for (const [file, blob] of held) uploads.take(file, blob);
      const { text, mentions } = withNames(message.text);
      const box = setup && !firstMessage(chatId) && !core.server.content(chatId) ? NEW_CHAT : chatId;
      const draft = drafts.get(box);
      drafts.change(box, {
        text: joinTexts(text, draft?.text ?? ''),
        mentions: { ...mentions, ...draft?.mentions },
        files: [...files, ...draft?.files ?? []],
        skills: own?.skills ?? draft?.skills,
        setup: draft?.setup ?? setup,
      });
      return box;
    },
  };
}

export type SendingMessages = ReturnType<typeof createSending>;
