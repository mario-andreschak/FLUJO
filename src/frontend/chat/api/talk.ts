import { actOnTeam, readChatTeams } from '@/frontend/components/Ultrateam/api';
import { chatService, type RestoreMode, type RevertPreview } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { meetingsService } from '@/frontend/services/meetings';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { workflowService, type WorkflowAction } from '@/frontend/services/workflows';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { ChangeAnswer, ChatFindAnswer, ChatSetup } from '@/shared/types/chatPage';
import type { Persona } from '@/shared/types/enduringAgent';
import type { CreateMeetingParticipantInput, MeetingSummary } from '@/shared/types/meeting';
import type { UltrateamAction, UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { distinctFlowNames, distinctModelNames } from '@/utils/shared/distinctNames';

export type { RestoreMode, RevertPreview, WorkflowAction };

export type AgentState = Persona['lifecycleState'];

/** Other AIs that were asked what they think of a chat. */
export interface SecondOpinion extends Pick<MeetingSummary, 'id' | 'participantNames'> {
  state: 'asking' | 'resting' | 'answered' | 'failed';
  /** When it got into this state. */
  at: number;
}

export interface AskedForOpinion {
  /** Nobody: FLUJO picks the best AI beside the one that answers here. */
  answerers?: ReadonlyArray<ChatSetup['answerer']>;
  question?: string;
}

const participantId = {
  ai: 'modelId', choice: 'modelId', agent: 'flowId', memory: 'personaId',
} as const satisfies Record<ChatSetup['answerer']['kind'], keyof CreateMeetingParticipantInput>;

const actionsOnOpinions = {
  stop: id => meetingsService.cancel(id),
  'go-on': id => meetingsService.resume(id),
  'put-away': id => meetingsService.putAway(id),
  'make-meeting': id => meetingsService.promoteToMeeting(id, { includeHost: true }),
} satisfies Record<string, (id: string) => Promise<unknown>>;

export type OpinionAction = keyof typeof actionsOnOpinions;

function opinionOf({ id, participantNames, status, activeParticipantCount, updatedAt }: MeetingSummary): SecondOpinion {
  const isWaiting = status === 'draft' || status === 'paused';
  const hasFailed = status === 'error' || activeParticipantCount === 0;
  const state = status === 'running' ? 'asking' : isWaiting ? 'resting' : hasFailed ? 'failed' : 'answered';
  return { id, participantNames, state, at: updatedAt };
}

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
  /** Stops what one tool does. The agent hears it and goes on. */
  stopStep(chatId: string, stepId: string): Promise<void>;
  /** Another AI reads the chat up to this message and answers into the chat. */
  askAnotherAi(chatId: string, upToMessageId: string, asked: AskedForOpinion): Promise<void>;
  /** The ones the person did not stop or put away. What the others said stands in the chat. */
  secondOpinions(chatId: string): Promise<SecondOpinion[]>;
  actOnSecondOpinion(id: string, action: OpinionAction): Promise<void>;
  goal(chatId: string): Promise<ChatGoal | null>;
  workflows(chatId: string): Promise<WorkflowRunView[]>;
  actOnWorkflow(chatId: string, runId: string, action: WorkflowAction): Promise<void>;
  teams(chatId: string): Promise<UltrateamView[]>;
  actOnTeam(teamId: string, action: UltrateamAction): Promise<void>;
  /** How an agent with memory is. Nothing: it is not there any more. */
  stateOfAgent(agentId: string): Promise<AgentState | undefined>;
  /** Turns an agent on that was off, paused or got stuck. */
  wakeAgent(agentId: string, state: AgentState): Promise<void>;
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
    stopStep: async (chatId, stepId) => { await chatService.cancelToolCall(chatId, stepId); },
    askAnotherAi: (conversationId, upToMessageId, { answerers, question }) => ask(`${meetings}/consult`, 'POST', {
      conversationId,
      upToMessageId,
      ...(question ? { ask: question } : {}),
      ...(answerers?.length ? { participants: answerers.map(({ kind, id, name }) => ({ name, [participantId[kind]]: id })) } : {}),
    }, OWNER_ACTION_HEADERS),
    secondOpinions: async chatId => (await meetingsService.listForConversation(chatId))
      .filter(({ origin, mode, status }) =>
        origin?.conversationId === chatId && mode === 'consult' && !origin.putAway && status !== 'cancelled')
      .map(opinionOf),
    async actOnSecondOpinion(id, action) { await actionsOnOpinions[action](id); },
    goal: chatId => chatService.getChatGoal(chatId),
    workflows: chatId => workflowService.listRuns(chatId),
    actOnWorkflow: (chatId, runId, action) => workflowService.act(chatId, runId, action),
    teams: chatId => readChatTeams(chatId),
    actOnTeam: async (teamId, action) => { await actOnTeam(teamId, action); },
    stateOfAgent: async agentId => (await personasService.list()).find(({ id }) => id === agentId)?.lifecycleState,
    async wakeAgent(agentId, state) {
      if (state === 'error') await personasService.recoverRuntime(agentId);
      else await personasService.update(agentId, { lifecycleState: 'idle' });
    },
    async answerers() {
      const [models, agents] = await Promise.all([modelService.tryLoadModels(), flowService.readFlows()]);
      if (!models) throw new Error('The AIs could not be loaded.');
      const names = new Map([...distinctModelNames(models), ...distinctFlowNames(agents)]);
      return [
        ...models.map(({ id, fallbackPolicy }) => ({ kind: fallbackPolicy ? 'choice' as const : 'ai' as const, id })),
        ...agents.filter(({ personaOwnership }) => !personaOwnership).map(({ id }) => ({ kind: 'agent' as const, id })),
      ].map(answerer => ({ ...answerer, name: names.get(answerer.id)! }));
    },
  };
}
