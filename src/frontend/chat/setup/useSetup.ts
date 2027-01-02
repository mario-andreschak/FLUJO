'use client';

import { useCallback, useMemo, useState } from 'react';
import isEmpty from 'lodash/isEmpty';
import keys from 'lodash/keys';
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import { useMay } from '@/frontend/access/rights';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { MissingInChat } from '@/shared/types/gone';
import type { TranslationKey } from '@/frontend/i18n';
import { NEW_CHAT, problemId, type ChatProblem, type FolderWork } from '../store';
import { createFolderWork, type FolderWorks } from '../store/folderWork';
import { useChatActions, useChatStore } from '../store/react';
import { isAi, isMeeting, isSomebody, MEETING, NOBODY, type Answerer } from './answerers';
import { isSamePath, type Folder } from './folders';
import { EMPTY_PLAN, everybody, memberOf, readyPlan } from './meeting/plan';
import { useNeedsAgent } from './NeedsAgent';
import { useSetupServices } from './services';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useReading } from '@/frontend/hooks/useReading';
import { triedAgent } from '@/frontend/utils/insideOtherPage';
import { useWhenAisChange } from './useWhenAisChange';

/** When one of these is different, somebody else may answer a new chat, somewhere else, or it asks more often. */
const WHAT_COUNTS = ['agents', 'models', 'permissions', 'personas', 'projects'] as const;

export type SetupChange = Partial<ChatSetup>;

/** The setup of one chat and what the parts that change it need to know. */
export interface SetupInHand {
  setup: ChatSetup;
  /** Resolves with whether it is saved. */
  change(change: SetupChange): Promise<boolean>;
  /** While Git makes its folder, and after it could not. */
  folderWork?: FolderWork;
  /** The chat goes on in the folder that `work` makes, also when its choice is closed meanwhile. Resolves with whether it does. */
  prepareFolder(work: () => Promise<Folder>, failed: TranslationKey): Promise<boolean>;
  /** Makes an agent that has what this chat has. The same `creationId` makes no second one. */
  saveAsAgent(creationId: string, name: string): Promise<{ id: string; name: string }>;
  /** Somebody answers in this chat right now, so a change counts from the next message. */
  isWorking: boolean;
  /** Something the next answer needs was deleted. */
  missing?: MissingInChat;
  problem?: ChatProblem;
}

export type FolderInHand = Pick<SetupInHand, 'folderWork' | 'prepareFolder'>;

/** Another AI takes over how it should answer, as far as it knows these settings. Another agent has steps of its own. */
function withChange(setup: ChatSetup, change: SetupChange): ChatSetup {
  const { answerer } = change;
  if (!answerer || answerer.id === setup.answerer.id) return { ...setup, ...change };
  return { ...setup, newerVersion: undefined, newestNext: undefined, options: isAi(answerer) && isAi(setup.answerer) ? setup.options : undefined, ...change };
}

type WithFolder = FolderInHand & Pick<SetupInHand, 'change'>;

/** `box`: whose folder it is. Choosing another one ends the wait for one that Git still makes. */
function useFolderInHand({ prepare, chose }: FolderWorks, box: string, folderWork: FolderWork | undefined, change: SetupInHand['change']): WithFolder {
  const latest = useLatest({ box, change });
  const changeAlsoFolder = useCallback((next: SetupChange) => {
    const isSaved = change(next);
    if ('folder' in next) chose(box, next.folder);
    return isSaved;
  }, [box, change, chose]);
  const prepareFolder = useCallback((work: () => Promise<Folder>, failed: TranslationKey) => prepare(box, work, folder => {
    const now = latest.current;
    void (now.box === box ? now.change : change)({ folder });
  }, failed), [box, change, latest, prepare]);
  return useMemo(() => ({ change: changeAlsoFolder, prepareFolder, ...(folderWork ? { folderWork } : {}) }), [changeAlsoFolder, prepareFolder, folderWork]);
}

function useFolderOfChat(box: string, change: SetupInHand['change']): WithFolder {
  const { folderWork } = useChatActions();
  return useFolderInHand(folderWork, box, useChatStore(({ folders }) => folders.get(box)), change);
}

const OWN = 'own';

/** The folder of something that is no chat. `onBusy` hears when there is one to wait for. */
export function useOwnFolder(change: SetupInHand['change'], onBusy: (isBusy: boolean) => void): WithFolder {
  const [folderWork, setFolderWork] = useState<FolderWork>();
  const tell = useLatest(onBusy);
  const [works] = useState(() => createFolderWork((_box, work) => {
    setFolderWork(work);
    tell.current(work?.isBusy ?? false);
  }));
  return useFolderInHand(works, OWN, folderWork, change);
}

/** What the person chose in the message box of Start stands before what FLUJO says a new chat begins with. */
export function useSetupOfNewChat(isWanted = true): SetupInHand & {
  /** What a new chat begins with is not known yet, so nothing of `setup` counts. */
  isLooking: boolean;
  /** Those who take part in the meeting are not known yet. */
  isGathering: boolean;
  /** Several are to answer: this one with somebody else, or those of the last meeting. The chat is one of them until `leaveMeeting`. */
  beginMeeting(withWhom?: Answerer, folder?: Folder): void;
  leaveMeeting(): void;
} {
  const services = useSetupServices();
  const needsAgent = useNeedsAgent();
  const { ask, changeDraft, getState } = useChatActions();
  const own = useChatStore(({ drafts }) => drafts.get(NEW_CHAT)?.setup);
  /** Where the meeting works that is being set up. */
  const [meeting, setMeeting] = useState<Pick<ChatSetup, 'folder'>>();
  const isWithMeeting = meeting !== undefined;
  const [gatherings, setGatherings] = useState(0);

  const { value: usual, readAgain: lookAgain } = useReading(isWanted ? `${needsAgent}` : null, () => services.newChat(), WHAT_COUNTS);
  const chosen = useMemo(
    () => own?.answerer && isMeeting(own.answerer) ? pick(own, 'folder') : pick(own, 'answerer', 'folder'), [own]);
  const mayBeginChat = useMay('edit');
  const { value: known } = useReading(
    isWanted && mayBeginChat && !isEmpty(chosen) ? JSON.stringify([chosen, 'folder' in chosen, needsAgent]) : null,
    () => services.newChat(chosen), WHAT_COUNTS,
  );
  const isLooking = usual === undefined;
  const missing = meeting ? undefined : ('answerer' in chosen ? known : usual)?.missing;
  const setup = useMemo((): ChatSetup => {
    const { answerer = NOBODY, level = 'ask', ...rest } = {
      ...omit(usual, 'missing'), ...(triedAgent() === undefined ? {} : { isTry: true as const }), ...omit(own, 'answerer'), ...chosen, ...(known && pick({ folder: undefined, ...known }, keys(chosen))),
      ...(meeting && { ...meeting, answerer: MEETING }),
    };
    // Git may not tell the branch right now that was seen when the folder was chosen.
    const branch = rest.folder && chosen.folder && isSamePath(rest.folder.path, chosen.folder.path) ? chosen.folder.branch : undefined;
    if (branch && rest.folder) rest.folder = { branch, ...rest.folder };
    return { apps: [], ...rest, answerer, level };
  }, [usual, own, chosen, known, meeting]);
  useWhenAisChange(lookAgain, isWanted && !isLooking && !isSomebody(setup.answerer));

  const changeChosen = useCallback(async (next: SetupChange) => {
    if (isWithMeeting && 'folder' in next) {
      setMeeting(now => now && { folder: next.folder });
      return true;
    }
    const before = getState().drafts.get(NEW_CHAT)?.setup;
    changeDraft(NEW_CHAT, { setup: pick(withChange({ ...setup, ...before }, next), [...keys(before), ...keys(next), 'options']) });
    return true;
  }, [changeDraft, getState, setup, isWithMeeting]);
  const inHand = useFolderOfChat(NEW_CHAT, changeChosen);
  const { change } = inHand;

  const beginMeeting = useCallback((withWhom?: Answerer, folder?: Folder) => {
    setMeeting({ folder: folder ?? setup.folder });
    setGatherings(now => now + 1);
    void ask(() => Promise.all([everybody(services), usual ?? services.newChat()])).then(([all, first]) => {
      if (!folder && !usual && !('folder' in chosen)) setMeeting(now => now && { folder: now.folder ?? first.folder });
      const { meeting: plan = EMPTY_PLAN } = { ...first, ...getState().drafts.get(NEW_CHAT)?.setup };
      const who = isSomebody(setup.answerer) ? setup.answerer : first.answerer;
      return change({ meeting: readyPlan(withWhom ? { ...plan, participants: [memberOf(withWhom)] } : plan, all, who) });
    }, () => undefined).finally(() => setGatherings(now => now - 1));
  }, [ask, change, chosen, getState, services, setup, usual]);

  return {
    setup,
    ...inHand,
    saveAsAgent: (creationId, name) => services.saveAsAgent(creationId, name, setup),
    isWorking: false,
    ...(missing ? { missing } : {}),
    isLooking,
    isGathering: gatherings > 0,
    beginMeeting,
    leaveMeeting: useCallback(() => setMeeting(undefined), []),
  };
}

/** `undefined` while the chat is not loaded. */
export function useSetupOfChat(chatId: string | undefined): SetupInHand | undefined {
  const { changeSetup, saveAsAgent, getState } = useChatActions();
  const setup = useChatStore(({ chats }) => chats.get(chatId ?? '')?.setup);
  const isWorking = useChatStore(({ chats }) => chats.get(chatId ?? '')?.run !== undefined);
  const problem = useChatStore(({ problems }) => problems.get(problemId('setup', chatId ?? '')));
  const changeSaved = useCallback(async (next: SetupChange) => {
    const now = chatId === undefined ? undefined : getState().chats.get(chatId)?.setup ?? setup;
    return chatId !== undefined && now !== undefined && changeSetup(chatId, withChange(now, next));
  }, [changeSetup, getState, chatId, setup]);
  const inHand = useFolderOfChat(chatId ?? '', changeSaved);
  return useMemo(() => setup && {
    setup,
    ...inHand,
    saveAsAgent: (creationId: string, name: string) => saveAsAgent(chatId!, creationId, name),
    isWorking,
    ...(setup.missing ? { missing: setup.missing } : {}),
    ...(problem ? { problem } : {}),
  }, [setup, inHand, saveAsAgent, chatId, isWorking, problem]);
}

/** A chat that has nobody takes who usually answers as soon as there is somebody, also when that happens in another window. */
export function useUsualAnswerer(chatId: string | undefined, inHand: SetupInHand | undefined): void {
  const { setupOf } = useChatActions();
  const change = inHand?.change;
  const look = useCallback(() => {
    if (chatId === undefined || !change) return;
    void setupOf(chatId).then(({ answerer }) => isSomebody(answerer) ? change({ answerer }) : false, () => false);
  }, [chatId, change, setupOf]);
  useWhenAisChange(look, change !== undefined);
}
