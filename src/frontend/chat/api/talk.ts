import { actOnTeam, readChatTeams } from '@/frontend/components/Ultrateam/api';
import { chatService, type RestoreMode, type RevertPreview } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { workflowService, type WorkflowAction } from '@/frontend/services/workflows';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { ChangeAnswer, ChatFindAnswer, ChatSetup } from '@/shared/types/chatPage';
import type { MeetingStatus, MeetingSummary } from '@/shared/types/meeting';
import type { UltrateamAction, UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { distinctFlowNames, distinctModelNames } from '@/utils/shared/distinctNames';

export type { RestoreMode, RevertPreview, WorkflowAction };

/** Other AIs that were asked what they think of a chat. */
export type SecondOpinion = Pick<MeetingSummary, 'id' | 'participantNames'>;

const underWay = new Set<MeetingStatus>(['draft', 'running', 'paused']);

/** What the talk asks the server for besides its messages. */
export interface TalkApi {
  /** Without words: the messages of the person. */
  findInChat(chatId: string, words: string, signal?: AbortSignal): Promise<ChatFindAnswer>;
  previewGoBack(chatId: string, messageId: string): Promise<RevertPreview>;
  /** Takes out this message and everything behind it. Asked again with the same id it is done once. */
  goBack(chatId: string, messageId: string, previewId: string, mode: RestoreMode, operationId: string): Promise<void>;
  /** 404: this was never done. 410: the chat went on, and it cannot be undone any more. */
  undoGoBack(chatId: string, operationId: string): Promise<void>;
  /** A new chat with everything up to this message, and the message. Asked again with the same id it is one chat. */
  branchChat(chatId: string, messageId: string, title: string, branchId: string): Promise<string>;
  leaveOut(chatId: string, messageId: string, disabled: boolean): Promise<ChangeAnswer>;
  /** Another AI reads the chat up to this message and answers into the chat. */
  askAnotherAi(chatId: string, upToMessageId: string): Promise<void>;
  /** The ones that are not finished. What the others said stands in the chat. */
  secondOpinions(chatId: string): Promise<SecondOpinion[]>;
  stopSecondOpinion(id: string): Promise<void>;
  goal(chatId: string): Promise<ChatGoal | null>;
  workflows(chatId: string): Promise<WorkflowRunView[]>;
  actOnWorkflow(chatId: string, runId: string, action: WorkflowAction): Promise<void>;
  teams(chatId: string): Promise<UltrateamView[]>;
  actOnTeam(teamId: string, action: UltrateamAction): Promise<void>;
  /** Everybody who can answer in a chat. */
  answerers(): Promise<Array<ChatSetup['answerer']>>;
}

type Ask = <Value>(
  path: string, method?: string, body?: unknown, headers?: HeadersInit, signal?: AbortSignal,
) => Promise<Value>;

export function createTalkApi(ask: Ask, chat: (chatId: string) => string): TalkApi {
  const meetings = '/v1/meetings';
  return {
    findInChat: (chatId, words, signal) =>
      ask(`${chat(chatId)}/search?${new URLSearchParams({ q: words })}`, 'GET', undefined, undefined, signal),
    previewGoBack: (chatId, messageId) => chatService.previewRevert(chatId, messageId),
    async goBack(chatId, messageId, previewId, mode, operationId) {
      await chatService.revertToMessage(chatId, messageId, previewId, mode, operationId);
    },
    undoGoBack: (chatId, operationId) => chatService.undoRevert(chatId, operationId),
    branchChat: async (chatId, messageId, title, id) => (await ask<{ conversationId: string }>(
      `${chat(chatId)}/fork`, 'POST', { messageId, half: 'head', title, id },
    )).conversationId,
    leaveOut: async (chatId, messageId, disabled) => ({
      at: {},
      ...await ask<Partial<ChangeAnswer>>(`${chat(chatId)}/disabled-messages`, 'PATCH', { messageIds: [messageId], disabled }),
    }),
    askAnotherAi: (conversationId, upToMessageId) =>
      ask(`${meetings}/consult`, 'POST', { conversationId, upToMessageId }, OWNER_ACTION_HEADERS),
    secondOpinions: async chatId => (await ask<Array<MeetingSummary & { origin?: { conversationId: string } }>>(
      `${meetings}?${new URLSearchParams({ originConversationId: chatId })}`,
    )).filter(({ origin, status }) => origin?.conversationId === chatId && underWay.has(status)),
    stopSecondOpinion: id => ask(`${meetings}/${encodeURIComponent(id)}/cancel`, 'POST'),
    goal: chatId => chatService.getChatGoal(chatId),
    workflows: chatId => workflowService.listRuns(chatId),
    actOnWorkflow: (chatId, runId, action) => workflowService.act(chatId, runId, action),
    teams: chatId => readChatTeams(chatId),
    actOnTeam: async (teamId, action) => { await actOnTeam(teamId, action); },
    async answerers() {
      const [models, agents] = await Promise.all([modelService.tryLoadModels(), flowService.readFlows()]);
      if (!models) throw new Error('The AIs could not be loaded.');
      const names = new Map([...distinctModelNames(models), ...distinctFlowNames(agents)]);
      return [
        ...models.map(({ id, fallbackPolicy }) => ({ kind: fallbackPolicy ? 'choice' as const : 'ai' as const, id })),
        ...agents.map(({ id }) => ({ kind: 'agent' as const, id })),
      ].map(answerer => ({ ...answerer, name: names.get(answerer.id)! }));
    },
  };
}
