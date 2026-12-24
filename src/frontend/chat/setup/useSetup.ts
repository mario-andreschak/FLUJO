'use client';

import { useCallback, useMemo, useState } from 'react';
import isEqual from 'lodash/isEqual';
import maxBy from 'lodash/maxBy';
import omit from 'lodash/omit';
import { readWorkspaceUiPreference, writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { chatTimeOf, type ChatSetup, type ConversationListItem } from '@/shared/types/chatPage';
import { NEW_CHAT, problemId, type ChatProblem } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { answererOfAi, isFirstThisThenThat, isSomebody, NOBODY, type Answerer } from './answerers';
import { folderAt, folderOf, isSamePath, projectOf, type Folder } from './folders';
import { useSetupServices, type SetupServices } from './services';
import { useLoaded } from './useLoaded';
import { useWhenAisChange } from './useWhenAisChange';

export type SetupChange = Partial<ChatSetup>;

/** The setup of one chat and what the parts that change it need to know. */
export interface SetupInHand {
  setup: ChatSetup;
  /** Resolves with whether it is saved. */
  change(change: SetupChange): Promise<boolean>;
  /** Somebody answers in this chat right now, so a change counts from the next message. */
  isWorking: boolean;
  problem?: ChatProblem;
}

type LastSetup = Partial<Pick<ChatSetup, 'answerer' | 'folder' | 'level'>>;

const LAST_SETUP = 'flujo-ui:chat:last-setup';

const readLastSetup = () => readWorkspaceUiPreference<LastSetup>(LAST_SETUP, {});

/** The next new chat starts with this: with the newest version of an agent, and on the branch its folder is on then. */
function remember(news: LastSetup): void {
  const { answerer, folder, level } = { ...readLastSetup(), ...news };
  writeWorkspaceUiPreference<LastSetup>(LAST_SETUP, {
    answerer: answerer && omit(answerer, 'version'),
    folder: folder && omit(folder, 'branch'),
    level,
  });
}

/** The message box keeps only what the person chose. The rest is as in the last new chat. */
function completed(chosen: Partial<ChatSetup> | undefined, first: ChatSetup): ChatSetup {
  const { answerer, apps, level } = chosen ?? {};
  return answerer && apps && level ? { ...chosen, answerer, apps, level } : { ...first, ...chosen };
}

/** Another AI has other levels, and another agent other steps. */
function withChange(setup: ChatSetup, change: SetupChange): ChatSetup {
  const isAnother = change.answerer !== undefined && change.answerer.id !== setup.answerer.id;
  return { ...setup, ...(isAnother ? { options: undefined, newerVersion: undefined } : {}), ...change };
}

/** Somebody as this installation knows them now. When they are gone, or nobody was chosen: the best connected AI. */
async function answererNow({ ais, agents, agentsWithMemory }: SetupServices, chosen: Answerer): Promise<Answerer> {
  const isIt = ({ id }: { id: string }) => id === chosen.id;
  if (chosen.kind === 'agent' || chosen.kind === 'memory') {
    const same = (await (chosen.kind === 'agent' ? agents() : agentsWithMemory())).find(isIt);
    if (same) return { ...chosen, name: same.name };
  }
  const connected = await ais();
  const answers = connected.find(isIt) ?? connected.find(ai => !isFirstThisThenThat(ai)) ?? connected[0];
  return answers ? answererOfAi(answers) : NOBODY;
}

/**
 * Where a chat works as the installation knows it now, and the folder that one is a copy of. `null` when it is gone, and
 * no answer while Git cannot say it.
 */
async function placeNow({ projects }: SetupServices, chosen: Folder): Promise<{ folder: Folder; project: Folder } | null> {
  const known = await projects();
  const project = projectOf(known, chosen.path);
  if (!project) {
    if (known.some(({ gitFailed }) => gitFailed)) throw new Error('The separate copies of a project could not be read.');
    return null;
  }
  const copy = isSamePath(project.path, chosen.path)
    ? undefined
    : project.git?.worktrees.find(({ path }) => isSamePath(path, chosen.path));
  const folder = copy ? folderAt(project, copy) : folderOf(project);
  return { folder: project.gitFailed ? { ...folder, branch: chosen.branch } : folder, project: folderOf(project) };
}

function rememberFolder(services: SetupServices, folder: Folder | undefined): void {
  if (folder) placeNow(services, folder).then(place => remember({ folder: place?.project }), () => undefined);
  else remember({ folder: undefined });
}

/** The chat this person started or used last. */
const lastOwnChat = (rows: Iterable<ConversationListItem>) => maxBy(
  [...rows].filter(({ source, parentConversationId, deletedAt }) =>
    !parentConversationId && !deletedAt && (!source || source === 'chat')),
  chatTimeOf,
);

export function useSetupOfNewChat(): SetupInHand & {
  /** Whether an AI is connected is not known yet. */
  isLooking: boolean;
  /** The next new chat starts like this one. */
  rememberSetup(): void;
} {
  const services = useSetupServices();
  const { changeDraft, getState, setupOf } = useChatActions();
  const own = useChatStore(({ drafts }) => drafts.get(NEW_CHAT)?.setup);
  const listIsRead = useChatStore(({ list }) => list.loaded);
  const [last] = useState(readLastSetup);

  const usualLevel = useLoaded(useCallback(async () => {
    const chat = lastOwnChat(getState().rows.values());
    return chat ? (await setupOf(chat.id)).level : 'matters';
  }, [getState, setupOf]), listIsRead && !last.level ? 'level' : null).value ?? 'matters';
  const first = useMemo(
    (): ChatSetup => ({ answerer: NOBODY, apps: [], level: usualLevel, ...last }),
    [last, usualLevel],
  );
  const chosen = useMemo(() => completed(own, first), [own, first]);

  const { value: answerer, readAgain: lookAgain } = useLoaded(
    useCallback((known: string) => answererNow(services, JSON.parse(known) as Answerer), [services]),
    JSON.stringify(chosen.answerer),
  );
  useWhenAisChange(lookAgain, answerer !== undefined && !isSomebody(answerer));
  const place = useLoaded(
    useCallback((known: string) => placeNow(services, JSON.parse(known) as Folder), [services]),
    chosen.folder ? JSON.stringify(chosen.folder) : null,
  ).value;

  const asItIsNow = useCallback((setup: ChatSetup) => withChange(setup, {
    ...(answerer && setup.answerer.id === chosen.answerer.id ? { answerer } : {}),
    ...(place !== undefined && isEqual(setup.folder, chosen.folder) ? { folder: place?.folder } : {}),
  }), [answerer, place, chosen]);
  const setup = useMemo(() => asItIsNow(chosen), [asItIsNow, chosen]);
  const change = useCallback(async (next: SetupChange) => {
    const newest = completed(getState().drafts.get(NEW_CHAT)?.setup, first);
    changeDraft(NEW_CHAT, { setup: withChange(asItIsNow(newest), next) });
    return true;
  }, [changeDraft, getState, first, asItIsNow]);

  return {
    setup,
    change,
    isWorking: false,
    isLooking: !isSomebody(setup.answerer) && answerer === undefined,
    rememberSetup: () => {
      remember({ answerer: setup.answerer, level: setup.level });
      if (place) remember({ folder: place.project });
      else rememberFolder(services, setup.folder);
    },
  };
}

/** `undefined` while the chat is not loaded. */
export function useSetupOfChat(chatId: string): SetupInHand | undefined {
  const services = useSetupServices();
  const { changeSetup, getState } = useChatActions();
  const setup = useChatStore(({ chats }) => chats.get(chatId)?.setup);
  const isWorking = useChatStore(({ chats }) => chats.get(chatId)?.run !== undefined);
  const problem = useChatStore(({ problems }) => problems.get(problemId('setup', chatId)));
  const change = useCallback(async (next: SetupChange) => {
    const now = getState().chats.get(chatId)?.setup;
    if (!now || !await changeSetup(chatId, withChange(now, next))) return false;
    if (next.answerer) remember({ answerer: next.answerer });
    if ('folder' in next) rememberFolder(services, next.folder);
    return true;
  }, [services, changeSetup, getState, chatId]);
  return useMemo(
    () => setup && { setup, change, isWorking, ...(problem ? { problem } : {}) },
    [setup, change, isWorking, problem],
  );
}
