'use client';

import { useCallback, useMemo, useState } from 'react';
import { readWorkspaceUiPreference, writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { ChatSetup } from '@/shared/types/chatPage';
import { NEW_CHAT, problemId, type ChatProblem } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { answererOfAi, isFirstThisThenThat, isSomebody, NOBODY, type Answerer } from './answerers';
import { useSetupServices, type SetupServices } from './services';
import { useLoaded } from './useLoaded';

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

type LastSetup = Pick<ChatSetup, 'answerer' | 'folder' | 'level'>;

const LAST_SETUP = 'flujo-ui:chat:last-setup';

const readLastSetup = () => readWorkspaceUiPreference<LastSetup | undefined>(LAST_SETUP, undefined);

/** The next new chat starts with this. */
export function rememberSetup({ answerer, folder, level }: ChatSetup): void {
  writeWorkspaceUiPreference<LastSetup>(LAST_SETUP, { answerer, folder, level });
}

/** Another AI has other levels, and another agent other steps. */
function withChange(setup: ChatSetup, change: SetupChange): ChatSetup {
  const isAnother = change.answerer !== undefined && change.answerer.id !== setup.answerer.id;
  return { ...setup, ...(isAnother ? { options: undefined, newerVersion: undefined } : {}), ...change };
}

/** Who answers in a new chat: the last one, else the best connected AI. */
async function whoAnswers({ ais, agents, agentsWithMemory }: SetupServices, last?: Answerer): Promise<Answerer> {
  const isThere = async () => {
    if (!last || !isSomebody(last)) return false;
    if (last.kind === 'agent') return (await agents()).some(({ id }) => id === last.id);
    if (last.kind === 'memory') return (await agentsWithMemory()).some(({ id }) => id === last.id);
    return (await ais()).some(({ id }) => id === last.id);
  };
  if (last && await isThere()) return last;
  const connected = await ais();
  const best = connected.find(ai => !isFirstThisThenThat(ai)) ?? connected[0];
  return best ? answererOfAi(best) : NOBODY;
}

export function useSetupOfNewChat(): SetupInHand & { isLookingForAnswerer: boolean } {
  const services = useSetupServices();
  const { changeDraft, getState } = useChatActions();
  const own = useChatStore(({ drafts }) => drafts.get(NEW_CHAT)?.setup);
  const hasChats = useChatStore(({ list }) => list.total > 0);
  const [last] = useState(readLastSetup);
  const found = useLoaded(useCallback(() => whoAnswers(services, last?.answerer), [services, last]), 'answerer');

  const setup = useMemo((): ChatSetup => {
    const answerer = own && isSomebody(own.answerer) ? own.answerer : found.value ?? NOBODY;
    return { apps: [], folder: last?.folder, level: last?.level ?? (hasChats ? 'never' : 'matters'), ...own, answerer };
  }, [own, found.value, last, hasChats]);
  const change = useCallback(async (next: SetupChange) => {
    changeDraft(NEW_CHAT, { setup: withChange(getState().drafts.get(NEW_CHAT)?.setup ?? setup, next) });
    return true;
  }, [changeDraft, getState, setup]);

  return { setup, change, isWorking: false, isLookingForAnswerer: found.value === undefined && !found.failed };
}

/** `undefined` while the chat is not loaded. */
export function useSetupOfChat(chatId: string): SetupInHand | undefined {
  const { changeSetup, getState } = useChatActions();
  const setup = useChatStore(({ chats }) => chats.get(chatId)?.setup);
  const isWorking = useChatStore(({ chats }) => chats.get(chatId)?.run !== undefined);
  const problem = useChatStore(({ problems }) => problems.get(problemId('setup', chatId)));
  const change = useCallback(async (next: SetupChange) => {
    const now = getState().chats.get(chatId)?.setup;
    if (!now) return false;
    const changed = withChange(now, next);
    rememberSetup(changed);
    return changeSetup(chatId, changed);
  }, [changeSetup, getState, chatId]);
  return useMemo(
    () => setup && { setup, change, isWorking, ...(problem ? { problem } : {}) },
    [setup, change, isWorking, problem],
  );
}

/** Words of a program do not belong in front of a person, but help whoever looks for the reason. */
export const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Does something that can fail, and says that it runs or why it did not work. */
export function useDoing(): {
  isBusy: boolean;
  failed?: string;
  run(work: () => Promise<unknown>): Promise<void>;
} {
  const [state, setState] = useState<{ isBusy: boolean; failed?: string }>({ isBusy: false });
  const run = useCallback(async (work: () => Promise<unknown>) => {
    setState({ isBusy: true });
    try {
      await work();
      setState({ isBusy: false });
    } catch (error) {
      setState({ isBusy: false, failed: reasonOf(error) });
    }
  }, []);
  return { ...state, run };
}
