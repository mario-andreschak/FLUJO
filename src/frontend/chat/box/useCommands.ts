import { useCallback, useEffect, useMemo, useState } from 'react';
import { createChatSlashCommands, type ChatSlashContext } from '@/frontend/components/Chat/chatSlashCommands';
import {
  literalSlashText,
  parseSlashCommand,
  type SlashCommandId,
  type SlashCommandNotice,
  type SlashCommandSpec,
} from '@/frontend/components/Chat/slashCommands';
import { chatSlashServices } from '@/frontend/components/Chat/useChatSlashCommands';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { workflowService } from '@/frontend/services/workflows';
import type { ChatSetup } from '@/shared/types/chatPage';
import { waitingMessages, withWords, type ChatContent, type Mentions } from '../store';
import { useChatActions, useChatStore } from '../store/react';

export interface CommandNote extends SlashCommandNotice {
  /** The box it stands above. */
  box: string;
}

interface Options {
  box: string;
  /** Missing while there is no chat yet. */
  chatId: string | undefined;
  setup: Partial<ChatSetup> | undefined;
  /** Sends a text as the Send button does. Returns the chat it went to. */
  onSend: (text: string) => string | undefined;
  onNewChat?: () => void;
  /** A goal or a workflow of the chat changed. */
  onChanged: () => void;
}

/** What only the server knows, asked for when a command wants to say it. */
const needsFacts: ReadonlySet<SlashCommandId> = new Set(['context', 'status', 'ultracode']);

async function readFacts(chatId: string): Promise<Partial<ChatSlashContext>> {
  const [chat, ultracode] = await Promise.all([
    chatService.getConversation(chatId, { messageLimit: 1 }).catch(() => undefined),
    workflowService.getChatUltracode(chatId).catch(() => undefined),
  ]);
  return {
    ultracode,
    ...(chat ? {
      contextInfo: chat.contextInfo,
      usage: chat.usage,
      messageCount: chat.transcriptWindow?.totalCount ?? chat.messages.length,
    } : {}),
  };
}

const countOf = (chat: ChatContent | undefined) =>
  (chat?.pages ?? []).reduce((sum, page) => sum + page.messages.length, 0) + (chat?.outbox.length ?? 0);

/** The commands behind "/": the ones of FLUJO and the workflows people saved as commands. */
export function useCommands({ box, chatId, setup, onSend, onNewChat, onChanged }: Options) {
  const { t, tp, formatNumber } = useI18n();
  const store = useChatActions();
  const chat = useChatStore(state => chatId === undefined ? undefined : state.chats.get(chatId));
  const title = useChatStore(state => chatId === undefined ? undefined : state.rows.get(chatId)?.title);
  const [workflowCommands, setWorkflowCommands] = useState<ChatSlashContext['workflowCommands']>();
  const [note, setNote] = useState<CommandNote>();

  const loadCommands = useCallback(() => {
    void workflowService.listCommands().then(setWorkflowCommands, () => undefined);
  }, []);
  useEffect(loadCommands, [loadCommands]);

  const hostFor = useCallback((id: string | undefined, facts: Partial<ChatSlashContext> = {}) => {
    const answerer = setup?.answerer;
    return createChatSlashCommands({
      conversationId: id ?? null,
      title,
      agentName: answerer?.name,
      ...(answerer?.kind === 'memory' ? { personaId: answerer.id, personaName: answerer.name } : {}),
      readOnly: false,
      messageCount: countOf(chat),
      runState: chat?.run ? 'running' : 'idle',
      queuedCount: chat ? waitingMessages(chat).length : 0,
      requireApproval: setup?.level !== 'never',
      workflowCommands,
      ...facts,
    }, {
      startNewConversation: () => onNewChat?.(),
      forkConversation: () => null,
      goalChanged: onChanged,
      workflowsChanged: onChanged,
      sendMessage: onSend,
    }, chatSlashServices, { t, tp, formatNumber });
  }, [chat, title, setup, workflowCommands, onSend, onNewChat, onChanged, t, tp, formatNumber]);

  const host = useMemo(() => hostFor(chatId), [hostFor, chatId]);
  const commands = useMemo(
    () => (host.commands ?? []).filter(({ id }) => id !== 'fork' && (id !== 'new' || onNewChat)),
    [host, onNewChat],
  );

  /** A goal in a new chat is also its first message, so the chat has to be there first. */
  const canStartChat = (command: SlashCommandSpec) => chatId === undefined && command.id === 'goal';

  /** The answer of a command. Nothing at all means that it did not come to run. */
  const run = async (command: SlashCommandSpec, args: string, mentions?: Mentions): Promise<SlashCommandNotice | null | undefined> => {
    const words = command.id === 'goal' ? withWords(args, mentions) : args;
    if (canStartChat(command) && args) {
      const started = onSend(args);
      if (started === undefined || !await store.isWithServer(started)) return undefined;
      return await hostFor(started).run(command.id, words);
    }
    const facts = chatId !== undefined && needsFacts.has(command.id) ? await readFacts(chatId) : {};
    return await hostFor(chatId, facts).run(command.id, words, command.name);
  };

  return {
    commands,
    loadCommands,
    whyNot(command: SlashCommandSpec): string | undefined {
      const answer = host.availability(command.id);
      return answer.available || canStartChat(command) ? undefined : answer.reason;
    },
    find: (text: string) => parseSlashCommand(text, commands),
    /** "//goal" is the way to say "/goal" to the AI. */
    asText: (text: string) => literalSlashText(text, commands) ?? text,
    /** Returns whether it did something, so that a text that did nothing can be corrected. */
    async run(command: SlashCommandSpec, args: string, mentions?: Mentions): Promise<boolean> {
      const answer = await run(command, args, mentions);
      setNote(answer ? { ...answer, box } : undefined);
      return answer !== undefined && answer?.tone !== 'error' && answer?.tone !== 'warning';
    },
    note: note?.box === box ? note : undefined,
    dismissNote: () => setNote(undefined),
  };
}

export type Commands = ReturnType<typeof useCommands>;
