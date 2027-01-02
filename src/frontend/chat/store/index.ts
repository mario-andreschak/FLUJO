import castArray from 'lodash/castArray';
import { createChatPageApi, type ChatPageApi, type MessagePageQuery } from '@/frontend/chat/api';
import { readWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { holdLock } from '@/frontend/utils/windowLock';
import { onCameBack } from '@/frontend/services/changes';
import { DEFAULT_WORKSPACE, getSelectedWorkspace, workspaceLocalStorageKey } from '@/frontend/utils/workspaceSelection';
import { chatTimeOf, type ChatHelper, type ChatPageWord, type ConversationListItem, type Positions } from '@/shared/types/chatPage';
import { createActions } from './actions';
import { createAsking, detailOf, isRefusal } from './asking';
import { createChanges } from './changes';
import { createChats } from './chats';
import { contentOf } from './chatWords';
import { createConnection } from './connection';
import { createCore } from './core';
import { deviceOfThisPage, type DeviceStorage } from './deviceStorage';
import { createDrafts, type DraftChange } from './drafts';
import { createLanes } from './lanes';
import { createChatList } from './list';
import { createMatters } from './matters';
import { createSending } from './sending';
import { matterOfBox, type ProblemAbout } from './state';
import { createTalkActions } from './talkActions';
import { createFolderWork } from './folderWork';
import { createUndos } from './undo';
import { createUploads } from './uploads';
import { createChatWork } from './work';

export * from './state';
export type { ChatWord } from './chatWords';
export type { DraftChange } from './drafts';
export { freeName, withNames, withWords, wordsForAddress } from './mentions';
export { problemOf, type Waiting } from './asking';
export { putAway } from './putAway';
export { chatsWhereSaid } from './said';
export { OTHER_NOT_TAKEN } from './talkActions';

/** How long a chat waits for the reading place this device has for it. What the device says later still counts. */
const DEVICE_ANSWERS_WITHIN_MS = 1_000;
const KEEPS_WATCH = 'flujo-keeps-watch-over-chats';
const OLD_PINS = 'flujo-ui:chat-sidebar:pinned';

/**
 * What the chat page knows, without React. The state is read-only: it changes by the actions below and by the
 * server's word. docs/architecture/chat-page-state.md says how the parts work together.
 */
export function createChatStore(
  api: ChatPageApi = createChatPageApi(),
  device: DeviceStorage = deviceOfThisPage(),
) {
  const core = createCore();
  const asking = createAsking();
  const lanes = createLanes();
  const settle = () => {
    changes.settle();
    sending.letArrivedGo();
  };

  const list = createChatList({
    api, asking, core, device,
    openedChat: () => core.openedChat(),
    onMoved: settle,
    onReadAgain: known => chats.listReadAgain(known),
    onChanged: chatIds => chats.changed(chatIds),
  });
  const matters = createMatters({
    api, asking, core,
    onMoved() {
      settle();
      forgetClosedCards();
    },
  });
  const chats = createChats({
    api, asking, core, list, matters,
    onMoved: settle,
    onFollow: () => connection.follow(),
    onPlace: (chatId, place) => void device.putPlace(chatId, place).catch(() => undefined),
    firstMessage: chatId => sending.firstMessage(chatId),
    isMessageOnItsWay: chatId => sending.isOnItsWay(chatId),
    deviceIsRead: () => deviceIsRead,
  });
  const changes = createChanges({
    asking, core, lanes,
    mark(chatIds) {
      const listBefore = list.copy.resets();
      const mattersBefore = matters.copy.resets();
      const chatsBefore = [...chatIds].map(id => [id, chats.copy(id)?.resets() ?? 0] as const);
      return at => (at.list === undefined || list.copy.hasReached(at.list, listBefore))
        && (at.matters === undefined || matters.copy.hasReached(at.matters, mattersBefore))
        && (at.chat === undefined || chatsBefore.every(([id, before]) =>
          chats.copy(id)?.hasReached(at.chat!, before) ?? core.openedChat() !== id));
    },
    onStale() {
      list.reset();
      matters.copy.reset();
    },
  });
  const uploads = createUploads({
    api, asking, core, device,
    onArrived: (fileId, reference) => drafts.fileArrived(fileId, reference),
  });
  const drafts = createDrafts({ core, device, asking, uploads });
  const undos = createUndos(core);
  const folderWork = createFolderWork((box, work) => {
    const folders = new Map(state.getState().folders);
    if (work) folders.set(box, work);
    else folders.delete(box);
    core.setLocal({ folders });
    core.publish();
  });
  const sending = createSending({ api, asking, core, changes, lanes, device, drafts, uploads, chats, undos });
  const actions = createActions({ api, asking, core, changes, chats, lanes, device, drafts, list, sending, undos });
  const work = createChatWork({ api, asking, core, chats });
  const talk = createTalkActions({ api, asking, core, changes, chats, lanes, drafts, sending, actions, work, undos });

  const forgetClosedCards = () => {
    if (matters.copy.position() === undefined) return;
    drafts.forgetTyped(box => {
      const matter = matterOfBox(box);
      return matter !== undefined && !core.server.matters().has(matter);
    });
  };

  const keepOnDevice = () => {
    drafts.flush();
    list.keepForNextVisit();
  };

  const leave = () => {
    keepOnDevice();
    changes.leave();
  };

  const openedCopy = () => {
    const chatId = core.openedChat();
    return chatId === undefined ? undefined : chats.copy(chatId);
  };

  const goOnFrom = (from: Positions, chat: string | undefined) => {
    if (from.list !== undefined) list.goesOnFrom(from.list);
    if (from.matters !== undefined) matters.copy.goesOnFrom(from.matters);
    if (from.chat !== undefined && chat !== undefined) chats.copy(chat)?.goesOnFrom(from.chat);
  };

  const take = (word: ChatPageWord, chat: string | undefined) => {
    switch (word.type) {
      case 'list': return list.take(word.data);
      case 'matters': return matters.copy.take(word.data.from, word.data.version, word.data);
      case 'chat':
      case 'chat-reset':
      case 'outbox':
      case 'setup': return chats.take(word);
      case 'hello': return goOnFrom(word.data.from, chat);
      case 'ping':
        goOnFrom(word.data.from, chat);
        if (chat !== undefined) chats.caughtUp(chat, word.data.from.chat ?? 0);
        return;
    }
  };

  const connection = createConnection({
    api, asking,
    request: () => ({
      list: list.copy.position(),
      matters: matters.copy.position(),
      chat: core.openedChat(),
      from: openedCopy()?.position(),
    }),
    onWord: take,
    onConnected: connected => core.setLocal({ connected }),
    onNewLife() {
      list.reset();
      matters.copy.reset();
      chats.resetAll();
    },
  });

  /**
   * A browser allows only a few connections to one address, so the windows nobody looks at let go of theirs, except for
   * the one that keeps watch: it tells the person what happens meanwhile.
   */
  let keepsWatch = false;
  const connectWhenNeeded = () => {
    if (keepsWatch || document.visibilityState === 'visible') connection.open();
    else connection.close();
  };
  const keepWatch = () => holdLock(workspaceLocalStorageKey(KEEPS_WATCH), 'exclusive', () => {
    let isOver = false;
    const setKeepsWatch = (keeps: boolean) => {
      keepsWatch = keeps;
      core.setLocal({ keepsWatch });
    };
    const { load, position, refresh, settled } = list.copy;
    const readOnce = () => (position() === undefined ? load() : settled());
    void (document.visibilityState === 'visible' ? readOnce() : refresh()).then(() => {
      if (isOver) return;
      setKeepsWatch(true);
      connectWhenNeeded();
    });
    return () => {
      isOver = true;
      setKeepsWatch(false);
    };
  });

  const comeBack = () => {
    connection.doubt();
    asking.wake();
  };

  let started = false;
  let triedDevice: () => void;
  const deviceIsRead = new Promise<void>(resolve => { triedDevice = resolve; });
  const readDevice = () => {
    setTimeout(triedDevice, DEVICE_ANSWERS_WITHIN_MS);
    return asking.until(async () => {
      try {
        const { drafts: written, unsent, places, opened } = await device.readAll();
        chats.takePlaces(places);
        const { unfolded } = state.getState();
        core.setLocal({
          unfolded: new Map([...unfolded, ...opened.map(({ chat, parts }) => [chat, new Set([...parts, ...unfolded.get(chat) ?? []])] as const)]),
        });
        drafts.takeSaved(written, device.takeLeftDrafts());
        forgetClosedCards();
        sending.goOn(unsent);
      } finally {
        triedDevice();
      }
    }, {
      isFinal: () => false,
      onTrouble: error => core.setProblem('device', undefined, error
        ? { key: 'chat.draft.notRead', detail: detailOf(error) }
        : undefined),
    });
  };

  const { state } = core;

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,

    /** Reads what the page needs and follows the server until the returned function is called. */
    start(): () => void {
      let isHere = true;
      if (!started) void readDevice();
      started = true;
      connectWhenNeeded();
      void list.copy.load();
      const savedPins = readWorkspaceUiPreference<unknown>(OLD_PINS, []);
      const oldPins = Array.isArray(savedPins)
        ? savedPins.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [];
      if (oldPins.length > 0) {
        const isDefaultWorkspace = getSelectedWorkspace() === DEFAULT_WORKSPACE;
        const key = workspaceLocalStorageKey(OLD_PINS);
        void asking.until(async () => {
          const resetsBefore = list.copy.resets();
          const { at } = await api.markChats([], {}, oldPins);
          try {
            window.localStorage.removeItem(key);
            if (isDefaultWorkspace) window.localStorage.removeItem(OLD_PINS);
          } catch { /* private mode */ }
          if (at.list !== undefined && !list.copy.hasReached(at.list, resetsBefore)) await list.copy.refresh();
        }, { isFinal: error => !isHere || isRefusal(error) }).catch(() => undefined);
      }
      void matters.copy.load();
      const forgetNews = device.listen(news => {
        if ('draft' in news) drafts.takeNews(news.draft);
        else sending.takeNews(news.sent);
      });
      const endWatch = keepWatch();
      const onVisibility = () => {
        core.publish();
        connectWhenNeeded();
        if (document.visibilityState === 'visible') comeBack();
        else keepOnDevice();
      };
      document.addEventListener('visibilitychange', onVisibility);
      const stopReturns = onCameBack(comeBack);
      window.addEventListener('online', comeBack);
      window.addEventListener('pagehide', leave);
      return () => {
        isHere = false;
        document.removeEventListener('visibilitychange', onVisibility);
        stopReturns();
        window.removeEventListener('online', comeBack);
        window.removeEventListener('pagehide', leave);
        list.keepForNextVisit();
        forgetNews();
        endWatch();
        connection.close();
      };
    },

    showList: list.showList,
    closeSections: list.closeSections,
    everyChat: list.everyChat,
    everySection: list.everySection,
    showMore: list.showMore,
    helpersOf: list.helpersOf,
    /** Asks for the helpers of a chat once, for a part that says by itself when they do not come. */
    readHelpers: list.readHelpers,
    async readWithHelpers(chatId: string): Promise<ChatHelper> {
      const [{ row }, children] = await Promise.all([api.openChat(chatId, { limit: 1 }), list.readHelpers(chatId)]);
      return { ...row, children };
    },
    filterChoices: () => api.filterChoices(),
    followNews: list.followNews,
    /** The chat with the newest answer of an automation. */
    async findAnswerOf(automation: string): Promise<string | undefined> {
      const { groups, rows } = await api.list({ automation, view: 'all', limit: 1 });
      return [...Object.values(groups).flat(), ...rows][0]?.automation?.newest;
    },
    /** Every chat an automation made, the newest first. */
    async chatsOf(automation: string): Promise<ConversationListItem[]> {
      const found: ConversationListItem[] = [];
      let cursor: string | undefined;
      do {
        const { groups, rows, nextCursor } = await api.list({ automation, view: 'all', cursor });
        found.push(...Object.values(groups).flat(), ...rows);
        cursor = nextCursor;
      } while (cursor !== undefined);
      return found.sort((left, right) => chatTimeOf(right) - chatTimeOf(left));
    },
    async findChats(q: string): Promise<ConversationListItem[]> {
      const { groups, rows } = await api.list(q ? { q } : {});
      return [...groups.needsYou, ...groups.working, ...groups.automations, ...rows];
    },
    /** The newest messages of a chat and its run, for a part that shows more of them than the talk keeps. */
    readContent: async (chatId: string, limit: number) => contentOf(await api.openChat(chatId, { limit }), undefined),
    readMessages: (chatId: string, query: MessagePageQuery) => api.messages(chatId, query),

    ask: asking.ask,

    offerUndo: undos.offer,
    undo: undos.undo,
    letUndoGo: undos.letGo,

    openChat: chats.open,
    showBeside: chats.showBeside,
    listen: chats.listen,
    readBefore: chats.readBefore,
    readAfter: chats.readAfter,
    readFirst: chats.readFirst,
    readNewest: chats.readNewest,
    readAround: chats.readAround,
    letGo: chats.letGo,
    lastSeen: chats.lastSeen,
    setLastSeen: chats.setLastSeen,
    readingPlace: chats.readingPlace,
    setReadingPlace: chats.setReadingPlace,
    /** Remembers for this chat that parts of the talk are open, or closed, on this device also after a reload. */
    unfold(chatId: string, parts: string | readonly string[], open: boolean) {
      const { unfolded } = state.getState();
      const changed = castArray(parts);
      const before = [...unfolded.get(chatId) ?? []].filter(part => !changed.includes(part));
      core.setLocal({ unfolded: new Map(unfolded).set(chatId, new Set([...before, ...(open ? changed : [])])) });
      core.publish();
      device.putOpened(chatId, changed, open).catch(() => undefined);
    },

    renameChat: actions.renameChat,
    markChats: actions.markChats,
    markSeen: actions.markSeen,
    changeSetup: actions.changeSetup,
    folderWork,
    saveAsAgent: actions.saveAsAgent,
    deleteChats: actions.deleteChats,
    restoreChats: actions.restoreChats,
    emptyTrash: actions.emptyTrash,
    deleteForGood: actions.deleteForGood,
    /** Nothing when it cannot be found out now. */
    chatsOfOthers: (asked: Parameters<ChatPageApi['chatsOfOthers']>[0]) => api.chatsOfOthers(asked).catch(() => undefined),
    copyChat: actions.copyChat,
    stopChat: actions.stopChat,
    answerMatter: actions.answerMatter,
    beginAgain: actions.beginAgain,

    leaveOut: talk.leaveOut,
    findInChat: api.findInChat,
    previewGoBack: talk.previewGoBack,
    goBack: talk.goBack,
    branchChat: talk.branchChat,
    sendCorrected: talk.sendCorrected,
    answerers: api.answerers,
    /** Keeps `work` of this chat up to date until the returned function is called. */
    followWork: work.follow,
    askAnotherAi: talk.askAnotherAi,
    stopStep: talk.stopStep,
    stateOfAgent: talk.stateOfAgent,
    wakeAgent: talk.wakeAgent,
    actOnSecondOpinion: talk.actOnSecondOpinion,
    actOnGoal: talk.actOnGoal,
    actOnWorkflow: talk.actOnWorkflow,
    actOnTeam: talk.actOnTeam,
    letHelpersGoOn: talk.letHelpersGoOn,
    goOnWithMeeting: talk.goOnWithMeeting,
    askMeeting: talk.askMeeting,
    notesOfMeeting: api.notesOfMeeting,
    noteInMeeting: api.noteInMeeting,
    teamsOfMeeting: api.teamsOfMeeting,
    startTeamInMeeting: api.startTeamInMeeting,

    setAppContext: sending.setAppContext,
    startChat: sending.start,
    startBeside: sending.startBeside,
    send: sending.send,
    sendBeside: sending.sendBeside,
    areKept: sending.areKept,
    isWithServer: sending.isWithServer,
    tryAgain: sending.tryAgain,
    editMessage: sending.edit,
    changeMessage: sending.change,
    removeMessage: sending.remove,

    /** Shows at once, not with the next frame: a text field must have what was typed. */
    changeDraft(chat: string, next: DraftChange) {
      drafts.change(chat, next);
      core.publish();
    },
    addDraftFiles(chat: string, added: readonly File[]) {
      const files = drafts.addFiles(chat, added);
      core.publish();
      return files;
    },
    removeDraftFile(chat: string, fileId: string) {
      drafts.removeFile(chat, fileId);
      core.publish();
    },
    tryCommand: drafts.tryCommand,
    uploadDraftFileAgain: drafts.uploadAgain,
    readDraftFile: uploads.read,

    /** What a chat is set to, without opening it. */
    setupOf: async (chatId: string) => (await api.openChat(chatId, { limit: 1 })).setup,
    /** What the list knows about a chat, without opening it. */
    rowOf: async (chatId: string) => (await api.openChat(chatId, { limit: 1 })).row,

    dismissProblem: (about: ProblemAbout, id?: string) => core.setProblem(about, id, undefined),
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;
