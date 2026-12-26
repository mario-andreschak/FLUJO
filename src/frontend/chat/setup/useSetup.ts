'use client';

import { useCallback, useMemo, useState } from 'react';
import isEqual from 'lodash/isEqual';
import maxBy from 'lodash/maxBy';
import omit from 'lodash/omit';
import { useGone } from '@/frontend/hooks/useGone';
import { useKeyChange } from '@/frontend/hooks/useKeyedState';
import { chatTimeOf, hasNoChatHere, type ChatSetup, type ConversationListItem } from '@/shared/types/chatPage';
import type { GoneKind, MissingInChat } from '@/shared/types/gone';
import { NEW_CHAT, problemId, type ChatProblem } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { answererOfAi, isAi, isMeeting, isSomebody, MEETING, NOBODY, type Answerer } from './answerers';
import { folderAt, folderOf, isSamePath, projectOf, type Folder } from './folders';
import { readLastSetup, rememberSetup, USUAL_LEVEL } from './lastSetup';
import { EMPTY_PLAN, everybody, memberOf, readyPlan } from './meeting/plan';
import { useNeedsAgent } from './NeedsAgent';
import { useSetupServices, type SetupServices } from './services';
import { useReading } from '@/frontend/hooks/useReading';
import { triedAgent } from '@/frontend/utils/insideOtherPage';
import { useWhenAisChange } from './useWhenAisChange';

export type SetupChange = Partial<ChatSetup>;

/** The setup of one chat and what the parts that change it need to know. */
export interface SetupInHand {
  setup: ChatSetup;
  /** Resolves with whether it is saved. */
  change(change: SetupChange): Promise<boolean>;
  /** Makes an agent that has what this chat has. The same `creationId` makes no second one. */
  saveAsAgent(creationId: string, name: string): Promise<{ id: string; name: string }>;
  /** Somebody answers in this chat right now, so a change counts from the next message. */
  isWorking: boolean;
  /** Something the next answer needs was deleted. */
  missing?: MissingInChat;
  problem?: ChatProblem;
}

/** The message box keeps only what the person chose. The rest is as in the last new chat. */
function completed(chosen: Partial<ChatSetup> | undefined, first: ChatSetup): ChatSetup {
  const { answerer, apps, level } = chosen ?? {};
  return answerer && apps && level ? { ...chosen, answerer, apps, level } : { ...first, ...chosen };
}

/** Another AI takes over how it should answer, as far as it knows these settings. Another agent has steps of its own. */
function withChange(setup: ChatSetup, change: SetupChange): ChatSetup {
  const { answerer } = change;
  if (!answerer || answerer.id === setup.answerer.id) return { ...setup, ...change };
  return { ...setup, newerVersion: undefined, newestNext: undefined, options: isAi(answerer) && isAi(setup.answerer) ? setup.options : undefined, ...change };
}

/**
 * Somebody as this installation knows them now. When they are gone, or nobody was chosen: the AI for new chats, or the
 * first agent where every chat needs one.
 */
async function answererNow({ ais, agents, agentsWithMemory }: SetupServices, chosen: Answerer, needsAgent: boolean): Promise<Answerer> {
  if (isMeeting(chosen)) return chosen;
  const isIt = ({ id }: { id: string }) => id === chosen.id;
  if (chosen.kind === 'agent' || chosen.kind === 'memory') {
    const same = (await (chosen.kind === 'agent' ? agents() : agentsWithMemory())).find(isIt);
    if (same) return { ...chosen, name: same.name };
  }
  if (needsAgent) {
    const [first] = await agents();
    return first ? { kind: 'agent', id: first.id, name: first.name } : NOBODY;
  }
  const connected = await ais();
  const answers = connected.find(isIt) ?? connected[0];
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
  if (folder) placeNow(services, folder).then(place => rememberSetup({ folder: place?.project }), () => undefined);
  else rememberSetup({ folder: undefined });
}

const GONE_KIND: Record<Answerer['kind'], GoneKind | undefined> = { ai: 'ai', choice: 'ai', agent: 'agent', memory: 'memory', meeting: undefined };

/** The chat this person started or used last. */
const lastOwnChat = (rows: Iterable<ConversationListItem>) => maxBy(
  [...rows].filter(({ id, source, parentConversationId, deletedAt }) =>
    !hasNoChatHere(id) && !parentConversationId && !deletedAt && (!source || source === 'chat')),
  chatTimeOf,
);

/** While it is not wanted nothing is asked, and afterwards it begins with what the last new chat left. */
export function useSetupOfNewChat(isWanted = true): SetupInHand & {
  /** Whether an AI is connected is not known yet. */
  isLooking: boolean;
  /** The next new chat starts like this one. */
  rememberSetup(): void;
  /** Several answer from now on: this one with somebody else, or those of the last meeting. */
  beginMeeting(withWhom?: Answerer): void;
} {
  const services = useSetupServices();
  const needsAgent = useNeedsAgent();
  const { ask, changeDraft, getState, setupOf } = useChatActions();
  const own = useChatStore(({ drafts }) => drafts.get(NEW_CHAT)?.setup);
  const listIsRead = useChatStore(({ list }) => list.loaded);
  const [last, setLast] = useState(readLastSetup);
  useKeyChange(isWanted, () => setLast(readLastSetup()));

  const usualLevel = useReading(isWanted && listIsRead && !last.level ? 'level' : null, async () => {
    const chat = lastOwnChat(getState().rows.values());
    return chat ? (await setupOf(chat.id)).level : USUAL_LEVEL;
  }).value ?? USUAL_LEVEL;
  const first = useMemo(
    (): ChatSetup => ({ answerer: NOBODY, apps: [], level: usualLevel, ...last, ...(triedAgent() === undefined ? {} : { isTry: true }) }),
    [last, usualLevel],
  );
  const chosen = useMemo(() => completed(own, first), [own, first]);

  const goneKind = GONE_KIND[chosen.answerer.kind];
  const { gone } = useGone(goneKind ?? 'ai', isWanted && goneKind ? chosen.answerer.id : undefined);
  const { value: answerer, readAgain: lookAgain } = useReading(
    isWanted ? JSON.stringify([chosen.answerer, needsAgent, Boolean(gone)]) : null,
    () => answererNow(services, chosen.answerer, needsAgent),
  );
  useWhenAisChange(lookAgain, isWanted && answerer !== undefined && !isSomebody(answerer));
  const place = useReading(
    isWanted && chosen.folder ? JSON.stringify(chosen.folder) : null,
    () => placeNow(services, chosen.folder!),
  ).value;

  const asItIsNow = useCallback((setup: ChatSetup) => withChange(setup, {
    ...(answerer && setup.answerer.id === chosen.answerer.id ? { answerer } : {}),
    ...(place !== undefined && isEqual(setup.folder, chosen.folder) ? { folder: place?.folder } : {}),
  }), [answerer, place, chosen]);
  const setup = useMemo(() => asItIsNow(chosen), [asItIsNow, chosen]);
  const change = useCallback(async (next: SetupChange) => {
    const newest = completed(getState().drafts.get(NEW_CHAT)?.setup, first);
    const changed = withChange(asItIsNow(newest), next);
    changeDraft(NEW_CHAT, { setup: isSomebody(changed.answerer) ? changed : omit(changed, 'answerer') });
    return true;
  }, [changeDraft, getState, first, asItIsNow]);

  const beginMeeting = useCallback((withWhom?: Answerer) => {
    const now = isMeeting(setup.answerer) ? first.answerer : setup.answerer;
    void change({ answerer: MEETING });
    void ask(() => everybody(services)).then(known => {
      const { meeting = first.meeting ?? EMPTY_PLAN } = getState().drafts.get(NEW_CHAT)?.setup ?? {};
      const plan = withWhom ? { ...meeting, participants: [memberOf(withWhom)] } : meeting;
      return change({ meeting: readyPlan(plan, known, now) });
    }, () => undefined);
  }, [ask, change, first, getState, services, setup.answerer]);

  return {
    setup,
    change,
    saveAsAgent: (creationId, name) => services.saveAsAgent(creationId, name, setup),
    isWorking: false,
    ...(gone ? { missing: { ...gone, ...(isSomebody(setup.answerer) ? { goesOnWith: { kind: 'ai', name: setup.answerer.name } } : {}) } } : {}),
    isLooking: !isSomebody(setup.answerer) && answerer === undefined,
    beginMeeting,
    rememberSetup: () => {
      if (isMeeting(setup.answerer)) rememberSetup({ meeting: setup.meeting });
      else rememberSetup({ answerer: setup.answerer, level: setup.level });
      if (place) rememberSetup({ folder: place.project });
      else rememberFolder(services, setup.folder);
    },
  };
}

/** `undefined` while the chat is not loaded. */
export function useSetupOfChat(chatId: string | undefined): SetupInHand | undefined {
  const services = useSetupServices();
  const { changeSetup, saveAsAgent, getState } = useChatActions();
  const setup = useChatStore(({ chats }) => chats.get(chatId ?? '')?.setup);
  const isWorking = useChatStore(({ chats }) => chats.get(chatId ?? '')?.run !== undefined);
  const problem = useChatStore(({ problems }) => problems.get(problemId('setup', chatId ?? '')));
  const change = useCallback(async (next: SetupChange) => {
    const now = chatId === undefined ? undefined : getState().chats.get(chatId)?.setup;
    if (chatId === undefined || !now || !await changeSetup(chatId, withChange(now, next))) return false;
    if (next.answerer && !isMeeting(next.answerer)) rememberSetup({ answerer: next.answerer });
    if ('folder' in next) rememberFolder(services, next.folder);
    return true;
  }, [services, changeSetup, getState, chatId]);
  return useMemo(() => setup && {
    setup,
    change,
    saveAsAgent: (creationId: string, name: string) => saveAsAgent(chatId!, creationId, name),
    isWorking,
    ...(setup.missing ? { missing: setup.missing } : {}),
    ...(problem ? { problem } : {}),
  }, [setup, change, saveAsAgent, chatId, isWorking, problem]);
}
