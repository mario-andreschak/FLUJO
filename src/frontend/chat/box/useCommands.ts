import { useCallback, useEffect, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import {
  createChatSlashCommands,
  GOAL_CONTROL_WORDS,
  type ChatSlashContext,
  type ChatSlashI18n,
  type ChatSlashServices,
} from '@/frontend/components/Chat/chatSlashCommands';
import {
  literalSlashText,
  parseSlashCommand,
  type ParsedSlashCommand,
  type SlashCommandId,
  type SlashCommandNotice,
  type SlashCommandSpec,
} from '@/frontend/components/Chat/slashCommands';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { personasService } from '@/frontend/services/personas';
import { workflowService } from '@/frontend/services/workflows';
import type { ChatSetup } from '@/shared/types/chatPage';
import { waitingMessages, withWords, type ChatContent, type ChatDraft, type ChatStore } from '../store';
import { useChatActions } from '../store/react';

const chatSlashServices: ChatSlashServices = {
  createGoal: (personaId, input) => personasService.createWorkItem(personaId, input),
  getGoal: (personaId, workItemId) => personasService.getWorkItem(personaId, workItemId),
  listGoals: (personaId) => personasService.listWorkItems(personaId),
  requestCompaction: (conversationId) => chatService.requestCompaction(conversationId),
  getChatGoal: (conversationId) => chatService.getChatGoal(conversationId),
  setChatGoal: (conversationId, text) => chatService.setChatGoal(conversationId, text),
  updateChatGoal: (conversationId, action) => chatService.updateChatGoal(conversationId, action),
  clearChatGoal: (conversationId) => chatService.clearChatGoal(conversationId),
  setChatUltracode: (conversationId, mode) => workflowService.setChatUltracode(conversationId, mode),
  listWorkflows: (conversationId) => workflowService.listRuns(conversationId),
  runWorkflowCommand: (conversationId, name, args) => workflowService.runCommand(conversationId, name, args),
  newId: () => uuidv4(),
};

export interface CommandNote extends SlashCommandNotice {
  /** The box it stands above. */
  box: string;
}

interface Options {
  box: string;
  /** Missing while there is no chat yet. */
  chatId: string | undefined;
  setup: ChatSetup | undefined;
  /** Sends a text as the Send button does. Returns the chat it went to. */
  onSend: (text: string) => string | undefined;
  /** Opens another chat, or without one the page for a new chat. */
  onOpenChat?: (chatId?: string) => void;
}

/** In a meeting nobody works for the person alone, so there is nothing these could be for. */
const inMeetings: ReadonlySet<SlashCommandId> = new Set(['new', 'help']);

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

export interface BoxCommandsOptions extends Options {
  store: ChatStore;
  words: ChatSlashI18n;
  workflowCommands?: ChatSlashContext['workflowCommands'];
  onNote?: (note: CommandNote | undefined) => void;
}

export function createBoxCommands({
  box, chatId, setup, onSend, onOpenChat, store, words, workflowCommands, onNote,
}: BoxCommandsOptions) {
  const answerer = setup?.answerer;

  const copyAndOpen = async (id: string): Promise<string | null> => {
    const copy = await store.copyChat(id);
    if (copy !== undefined) onOpenChat?.(copy);
    return copy ?? null;
  };

  const hostFor = (id: string | undefined, facts: Partial<ChatSlashContext> = {}, send: (text: string) => void = onSend) => {
    const { chats, rows } = store.getState();
    const chat = id === undefined ? undefined : chats.get(id);
    return createChatSlashCommands({
      conversationId: id ?? null,
      title: id === undefined ? undefined : rows.get(id)?.title,
      agentName: answerer?.name,
      ...(answerer?.kind === 'memory' && answerer.id ? { personaId: answerer.id, personaName: answerer.name } : {}),
      readOnly: answerer?.kind === 'memory' && !answerer.id,
      messageCount: countOf(chat),
      runState: chat?.run ? 'running' : 'idle',
      queuedCount: waitingMessages(chat).length,
      approvalLevel: setup?.level,
      workflowCommands,
      ...facts,
    }, {
      startNewConversation: () => onOpenChat?.(),
      forkConversation: () => id === undefined ? null : copyAndOpen(id),
      sendMessage: send,
    }, chatSlashServices, words);
  };

  const host = hostFor(chatId);
  const opensChats: readonly SlashCommandId[] = ['new', 'fork'];
  const known = (host.commands ?? []).filter(({ id }) => (answerer?.kind !== 'meeting' || inMeetings.has(id))
    && (!opensChats.includes(id) || Boolean(onOpenChat)));

  const isChatGoal = ({ id }: SlashCommandSpec) => id === 'goal' && answerer?.kind !== 'memory';
  /** The goal of a new chat is also its first message. The goals of an agent with memory need no chat. */
  const canBeginChat = (command: SlashCommandSpec) => chatId === undefined && isChatGoal(command);
  const isGoal = (args: string) => args !== '' && !GOAL_CONTROL_WORDS.has(args.toLowerCase());
  const hasAttachments = (written?: ChatDraft) => Boolean(written?.files.length || written?.skills?.length);
  const whyNot = (command: SlashCommandSpec): string | undefined => {
    const answer = host.availability(command.id);
    return answer.available || canBeginChat(command) ? undefined : answer.reason;
  };
  const commands = known.filter(command => (command.id !== 'new' || chatId !== undefined) && !whyNot(command));

  return {
    commands,
    whyNot,
    find: (text: string) => parseSlashCommand(text, known),
    /** Somebody works for it, as for a message. */
    givesWork: ({ command, args }: ParsedSlashCommand) => args !== '' || command.id === 'workflow-command',
    /** "//goal" is the way to say "/goal" to the AI. */
    asText: (text: string) => literalSlashText(text, known) ?? text,
    /** Runs a command. The text of `written` stands in the box again when the command did nothing. */
    async run(command: SlashCommandSpec, args: string, written?: ChatDraft): Promise<void> {
      const sendsGoal = isChatGoal(command) && isGoal(args) && (chatId === undefined || hasAttachments(written));
      const chat = sendsGoal ? onSend(args) : chatId;
      if (sendsGoal && chat === undefined) return;
      const place = chat ?? box;

      const work = async () => {
        if (sendsGoal && !await store.isWithServer(place)) return false;
        let isSent = true;
        const facts = chat !== undefined && needsFacts.has(command.id) ? await readFacts(chat) : { isAnsweringGoal: sendsGoal };
        const answer = await hostFor(chat, facts, text => { isSent = onSend(text) !== undefined; })
          .run(command.id, command.id === 'goal' ? withWords(args, written?.mentions) : args, command.name);
        onNote?.(answer ? { ...answer, box: answer.conversationId ?? place } : undefined);
        return isSent && answer?.tone !== 'error' && answer?.tone !== 'warning';
      };
      if (written) await store.tryCommand(place, withWords(written.text, written.mentions), work);
      else await work();
    },
  };
}

/** The commands behind "/": the ones of FLUJO and the workflows people saved as commands. */
export function useCommands(options: Options) {
  const { t, tp, formatNumber } = useI18n();
  const store = useChatActions();
  const [workflowCommands, setWorkflowCommands] = useState<ChatSlashContext['workflowCommands']>();
  const [note, setNote] = useState<CommandNote>();

  const loadCommands = useCallback(() => {
    void workflowService.listCommands().then(setWorkflowCommands, () => undefined);
  }, []);
  useEffect(loadCommands, [loadCommands]);

  return {
    ...createBoxCommands({ ...options, store, words: { t, tp, formatNumber }, workflowCommands, onNote: setNote }),
    loadCommands,
    note: note?.box === options.box ? note : undefined,
    dismissNote: () => setNote(undefined),
  };
}

export type Commands = ReturnType<typeof useCommands>;
