import omit from 'lodash/omit';
import { ownTimeZone } from '@/utils/shared/timeZone';
import { v4 as uuid } from 'uuid';
import type { ChatPageApi, MessagePatch } from '@/frontend/chat/api';
import { getConversationMcpSkills } from '@/frontend/services/mcp/skillSessionStore';
import { byServerClock } from '@/frontend/services/serverClock';
import type { McpAppModelContext, McpAppModelContextMap } from '@/shared/types/chat';
import type { ChangeAnswer, ChatSetup, ConversationListItem, FileReference, SendMessage } from '@/shared/types/chatPage';
import { mcpSkillCacheKey, parseMcpSkillUri } from '@/shared/types/mcp/skills';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { detailOf, isGone, isRefusal, statusOf, type Asking } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core, OwnChange } from './core';
import type { DeviceStorage, SentDraft, UnsentMessage } from './deviceStorage';
import type { Drafts } from './drafts';
import type { Lanes } from './lanes';
import { withWords } from './mentions';
import { findMessage } from './messagePages';
import { NEW_CHAT, type ChatContent, type ChatDraft, type ChatProblem, type DraftFile, type DraftSkill, type OwnMessage, type WrittenBefore } from './state';
import type { Undos } from './undo';
import { FileNotUploaded, type Uploads } from './uploads';

/** The text and the files as they stand in the box: with names, and also with files that are still on their way. */
export type MessageToSend =
  & Pick<SendMessage, 'text' | 'when' | 'appContexts' | 'to' | 'isTrial'>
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
  undos: Undos;
}

interface Sending {
  /** With `refused` it stays here until the person says what happens with it. */
  message: UnsentMessage;
  shown: OwnMessage;
  change: OwnChange;
  /** It may be with the server, although there was no answer. */
  asked: boolean;
  /** Until this device has it, or cannot keep it. */
  kept?: Promise<void>;
}

const nothingLoaded: ChatContent = { pages: [], outbox: [] };
const nowhere: ChangeAnswer = { at: {} };

export const workLane = (chatId: string) => `work:${chatId}`;
export const lifeLane = (chatId: string) => `life:${chatId}`;

function rowOfNewChat({ chat, text, setup, createdAt, refused, chatDeletedAt }: UnsentMessage): ConversationListItem {
  return {
    id: chat,
    title: buildConversationTitle(text),
    flowId: null,
    createdAt,
    updatedAt: createdAt,
    lastUserMessageAt: createdAt,
    status: refused ? 'error' : 'running',
    source: setup?.answerer.kind === 'meeting' ? 'meeting' : 'chat',
    ...(chatDeletedAt === undefined ? {} : { deletedAt: chatDeletedAt }),
  };
}

function referenceOf({ reference, id, name, size, type }: DraftFile): FileReference {
  return reference ?? { id, name, size, mimeType: type };
}

export function draftFileOf(reference: FileReference): DraftFile {
  const { id, name, size = 0, mimeType: type = '' } = reference;
  return { id, name, size, type, reference };
}

export function draftSkillOf(chatId: string, key: string): DraftSkill {
  const known = getConversationMcpSkills(chatId).find(
    ({ identity, manifest }) => mcpSkillCacheKey(identity.serverName, identity.skillUri, manifest.digest) === key,
  );
  if (known) return { key, name: known.entry.frontmatter.name };
  try {
    const [, skillUri] = JSON.parse(key) as [unknown, unknown];
    return { key, name: parseMcpSkillUri(skillUri).name };
  } catch {
    return { key, name: key };
  }
}

function withOwnMessage(content: ChatContent | undefined, { message, shown }: Sending): ChatContent {
  const chat = content ?? { ...nothingLoaded, setup: message.setup };
  return { ...chat, outbox: [...chat.outbox.filter(entry => entry.clientId !== shown.clientId), shown] };
}

/**
 * Messages of this person on their way to the server. A message is kept on this device before the first request and
 * until the server has it, so it survives a reload. The messages of one chat go out one after the other.
 */
export function createSending({ api, asking, core, changes, lanes, device, drafts, uploads, chats, undos }: Options) {
  const onTheirWay = new Map<string, Sending>();
  const takenBackChats = new Set<string>();
  const takenBackMessages = new Set<string>();
  /** What the views of apps want the AI to know with the next message of their chat. */
  const appContexts = new Map<string, McpAppModelContextMap>();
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

  /** Nothing while the chat is still being read. */
  const runOf = (chatId: string) => {
    const chat = core.state.getState().chats.get(chatId);
    return chat?.setup && (chat.run?.id ?? null);
  };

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

  /** Its files stand in a box now, or come back with Undo. */
  const forgottenWithoutFiles = async ({ clientId, files = [] }: UnsentMessage) => {
    await uploads.hold(files);
    await forgotten(clientId);
  };

  const save = (message: UnsentMessage, from?: SentDraft) => device.putUnsent(message, from, uploads.bytes);

  const show = (message: UnsentMessage, asked: boolean): Sending => {
    const { chat, clientId, text, files, skills, when, to, into, createdAt, refused } = message;
    const sending: Sending = {
      message,
      asked,
      shown: {
        clientId,
        text,
        files: files?.map(referenceOf),
        ...(skills?.length ? { skills: skills.map(({ key }) => key) } : {}),
        when,
        to,
        into,
        acceptedAt: byServerClock(createdAt),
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
      timeZone: ownTimeZone(),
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
    sending.kept = kept(keeping);
    return lanes.run([workLane(chat)], async () => {
      await sending.kept;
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

  /** `box`: where the message was written. It is empty then. */
  const send = (chat: string, given: MessageToSend & { setup?: ChatSetup }, box?: string) => {
    const { text, mentions, skills, ...rest } = given;
    const emptied = box === undefined ? undefined : drafts.empty(box);
    const contexts = appContexts.get(chat);
    appContexts.delete(chat);
    const message: UnsentMessage = {
      ...(contexts ? { appContexts: contexts } : {}),
      ...rest,
      ...(skills?.length ? { skills } : {}),
      text: withWords(text, mentions),
      clientId: uuid(),
      chat,
      into: given.setup ? null : runOf(chat),
      createdAt: emptied?.sentAt ?? Date.now(),
    };
    const sending = show(message, false);
    chats.readsAtEnd(chat);
    core.publish();
    void deliver(sending, save(message, emptied?.from).catch((error: unknown) => {
      if (box !== undefined) drafts.saveAgain(box);
      throw error;
    }));
  };

  const start = (message: FirstMessage, box?: string) => {
    const chat = uuid();
    const told = appContexts.get(NEW_CHAT);
    if (told) appContexts.set(chat, told);
    appContexts.delete(NEW_CHAT);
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
    sets: Object.keys(patch).map(part => `${part}:${clientId}`),
    request: () => api.patchMessage(chatId, clientId, patch),
    about: 'message',
    id: chatId,
    refused: 'chat.page.marksNotSaved',
    refusedWith: { 409: 'chat.page.messageAlreadyDelivered' },
  });

  /**
   * The message leaves the talk. What the server may have of it is taken out there too. Says whether it is out, and
   * whether the server has its chat.
   */
  const takeOut = async (chatId: string, clientId: string) => {
    const sending = onTheirWay.get(clientId);
    if (sending) {
      letGo(sending);
      core.publish();
      void forgottenWithoutFiles(sending.message);
      if (!sending.asked) {
        takenBackMessages.add(clientId);
        return { isOut: true, isChatThere: false };
      }
    }
    let isWithAgent = false;
    const answer = await changes.make({
      chats: new Set([chatId]),
      content: content => content && {
        ...content,
        outbox: content.outbox.filter(entry => entry.clientId !== clientId),
      },
      lanes: [workLane(chatId)],
      request: () => api.deleteMessage(chatId, clientId).catch((error: unknown) => {
        isWithAgent = statusOf(error) === 409;
        throw error;
      }),
      about: 'message',
      id: chatId,
      refused: 'chat.page.marksNotSaved',
      refusedWith: { 409: 'chat.page.messageAlreadyDelivered' },
      whenGone: sending && nowhere,
    });
    const isOut = answer !== undefined || !(isWithAgent || isPlaced(chatId, clientId));
    if (isOut) takenBackMessages.add(clientId);
    return {
      isOut,
      isChatThere: isWithAgent || (answer !== undefined && answer !== nowhere),
    };
  };

  /** A message that is on its way or waits, as it was written. */
  const writtenIn = (chatId: string, clientId: string) => {
    const own = onTheirWay.get(clientId)?.message;
    const entry = core.state.getState().chats.get(chatId)?.outbox.find(item => item.clientId === clientId);
    return own ?? (entry && {
      ...entry,
      files: entry.files?.map(draftFileOf),
      skills: entry.skills?.map(key => draftSkillOf(chatId, key)),
      setup: undefined,
    });
  };

  /**
   * A message leaves the talk, for good or with what of it goes `back` into the box, in front of what stands there. This
   * shows at once: the person writes on while the server is asked. When nothing is left that can make this chat, the box
   * of the new chat takes over and `onMove` hears its name. When the server has the chat after all, everything goes back
   * to it, without a message that the agent has already. Says whether the message is out.
   */
  const leave = async (chatId: string, clientId: string, back: WrittenBefore | undefined, onMove?: (box: string) => void) => {
    const { setup, appContexts: contexts } = onTheirWay.get(clientId)?.message ?? {};
    if (contexts) appContexts.set(chatId, { ...contexts, ...appContexts.get(chatId) });
    const isNeverMade = setup !== undefined && !core.server.content(chatId)
      && !messagesTo(chatId).some(({ message }) => message.setup && message.clientId !== clientId);
    const box = isNeverMade ? NEW_CHAT : chatId;
    const isOfCommand = drafts.isTrying(chatId)
      && (isNeverMade || messagesTo(chatId).at(-1)?.message.clientId === clientId);
    if (isNeverMade) {
      takenBackChats.add(chatId);
      drafts.move(chatId, box);
      drafts.putInFront(box, { words: '', setup });
    }
    const written = back && { ...back, words: isOfCommand ? '' : back.words };
    const putBack = written && drafts.putInFront(box, written);
    const taking = takeOut(chatId, clientId);
    if (isNeverMade) onMove?.(box);
    const { isOut, isChatThere } = await taking;
    if (!isOut && putBack) drafts.takeFromFront(box, putBack);
    if (!isNeverMade || !isChatThere) return isOut;
    drafts.move(box, chatId);
    core.publish();
    if ([undefined, chatId].includes(core.openedChat())) onMove?.(chatId);
    return isOut;
  };

  return {
    firstMessage,
    isOnItsWay: (chatId: string) => messagesTo(chatId).some(isWanted),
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
    /** Without anything in it the AI no longer knows from the app what it was told before. */
    setAppContext(chatId: string, app: string, context: McpAppModelContext) {
      appContexts.set(chatId, { ...appContexts.get(chatId), [app]: context });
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
    /** From then on a reload finds the messages on their way to this chat. */
    async areKept(chatId: string): Promise<void> {
      await Promise.all(messagesTo(chatId).map(sending => sending.kept));
    },
    /** Waits for the messages on their way. False when the message that makes the chat was refused or taken back. */
    async isWithServer(chatId: string): Promise<boolean> {
      const waitingFor = messagesTo(chatId).at(-1)?.message.clientId;
      await lanes.idle([workLane(chatId)]);
      return firstMessage(chatId) === undefined
        && !takenBackChats.has(chatId)
        && (waitingFor === undefined || (!onTheirWay.has(waitingFor) && !takenBackMessages.has(waitingFor)));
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
    /** Takes a message back. Undo sends it again. `onMove`: see `leave`. */
    async remove(chatId: string, clientId: string, onMove?: (box: string) => void): Promise<void> {
      const message = writtenIn(chatId, clientId);
      const leaving = leave(chatId, clientId, undefined, onMove);
      if (!message) {
        await leaving;
        return;
      }
      const { text, files, skills, when, setup } = message;
      const changeOffer = undos.offer({
        says: ({ t }) => t('chat.box.takenBack'),
        undo() {
          const again = { text, files, skills };
          if (setup && takenBackChats.has(chatId) && !core.server.row(chatId)) onMove?.(start({ ...again, setup }));
          else send(chatId, { ...again, when, setup: firstMessage(chatId)?.setup });
        },
        letGo: () => uploads.drop(files ?? []),
      });
      if (!await leaving) changeOffer();
    },
    /** Brings a message back into the box. */
    async edit(chatId: string, clientId: string, onMove?: (box: string) => void): Promise<void> {
      const message = writtenIn(chatId, clientId);
      if (message) await leave(chatId, clientId, { words: message.text, files: message.files, skills: message.skills }, onMove);
    },
  };
}

export type SendingMessages = ReturnType<typeof createSending>;
