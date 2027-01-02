import { actOnTeam, readChatTeams } from '@/frontend/components/Ultrateam/api';
import { chatService, type RestoreMode, type RevertPreview } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { workflowService, type WorkflowAction } from '@/frontend/services/workflows';
import type { ChatGoal, ChatGoalAction } from '@/shared/types/chatGoal';
import type { OneAnswerer, ChangeAnswer, ChatFindAnswer } from '@/shared/types/chatPage';
import type { Persona } from '@/shared/types/enduringAgent';
import type { CreateMeetingParticipantInput, MeetingSummary } from '@/shared/types/meeting';
import type { UltrateamAction, UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { distinctFlowNames, distinctModelNames } from '@/utils/shared/distinctNames';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import type { Ask } from './ask';
import { meetingPath } from './meetings';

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
  answerers?: readonly OneAnswerer[];
  question?: string;
}

const participantId = {
  ai: 'modelId', choice: 'modelId', agent: 'flowId', memory: 'personaId',
} as const satisfies Record<OneAnswerer['kind'], keyof CreateMeetingParticipantInput>;

const actionsOnOpinions = {
  stop: (ask, path) => ask(`${path}/cancel`, 'POST'),
  'go-on': (ask, path) => ask(`${path}/resume`, 'POST', {}),
  'put-away': (ask, path) => ask(path, 'PATCH', { putAway: true }),
  'make-meeting': (ask, path) => ask(`${path}/promote`, 'POST', { includeHost: true }),
} satisfies Record<string, (ask: Ask, path: string) => Promise<unknown>>;

export type OpinionAction = keyof typeof actionsOnOpinions;

function opinionOf({ id, participantNames, status, activeParticipantCount, updatedAt }: MeetingSummary): SecondOpinion {
  const isWaiting = status === 'draft' || status === 'paused';
  const hasFailed = status === 'error' || activeParticipantCount === 0;
  const state = status === 'running' ? 'asking' : isWaiting ? 'resting' : hasFailed ? 'failed' : 'answered';
  return { id, participantNames, state, at: updatedAt };
}

export type BranchHalf = 'head' | 'tail';

/** What the talk asks the server for besides its messages. */
export interface TalkApi {
  /** Without words: the messages of the person. */
  findInChat(chatId: string, words: string, signal?: AbortSignal): Promise<ChatFindAnswer>;
  previewGoBack(chatId: string, messageId: string): Promise<RevertPreview>;
  /**
   * Takes out this message and everything behind it. Asked again with the same id it is done once. The answer names the
   * files that could not be put back.
   */
  goBack(chatId: string, messageId: string, previewId: string, mode: RestoreMode, operationId: string): Promise<readonly string[]>;
  /** 404: this was never done. 410: the chat went on, and it cannot be undone any more. The answer is as for `goBack`. */
  undoGoBack(chatId: string, operationId: string): Promise<readonly string[]>;
  /** Tries only `files` again after one of the two. */
  putFilesBack(chatId: string, operationId: string, files: readonly string[]): Promise<readonly string[]>;
  /** A new chat with this message, and what stands before it (`head`) or after it (`tail`). Asked again with the same id it is one chat. */
  branchChat(chatId: string, messageId: string, branchId: string, half?: BranchHalf): Promise<string>;
  /** Another version of this chat with everything before this message: what the person sends there stands in its place. `again`: it is the same message. */
  correctMessage(chatId: string, messageId: string, versionId: string, again?: boolean): Promise<string>;
  /** Deletes one version of a chat. The others stay. */
  dropVersion(versionId: string): Promise<void>;
  leaveOut(chatId: string, messageId: string, disabled: boolean): Promise<ChangeAnswer>;
  /** Stops what one tool does. The agent hears it and goes on. */
  stopStep(chatId: string, stepId: string): Promise<void>;
  /** Another AI reads the chat up to this message and answers into the chat. */
  askAnotherAi(chatId: string, upToMessageId: string, asked: AskedForOpinion): Promise<void>;
  /** The ones the person did not stop or put away. What the others said stands in the chat. */
  secondOpinions(chatId: string): Promise<SecondOpinion[]>;
  actOnSecondOpinion(id: string, action: OpinionAction): Promise<void>;
  goal(chatId: string): Promise<ChatGoal | null>;
  actOnGoal(chatId: string, action: ChatGoalAction): Promise<void>;
  workflows(chatId: string): Promise<WorkflowRunView[]>;
  actOnWorkflow(chatId: string, runId: string, action: WorkflowAction): Promise<void>;
  teams(chatId: string): Promise<UltrateamView[]>;
  actOnTeam(teamId: string, action: UltrateamAction): Promise<void>;
  /** How many helpers did not finish and can go on together. */
  stuckHelpers(chatId: string): Promise<number>;
  /** The helper this chat belongs to goes on, or `all` that did not finish. It answers when they are done, and is an error when one did not start. */
  letHelpersGoOn(chatId: string, which: 'this' | 'all'): Promise<void>;
  /** How an agent with memory is. Nothing: it is not there any more. */
  stateOfAgent(agentId: string): Promise<AgentState | undefined>;
  /** Turns an agent on that was off, paused or got stuck. */
  wakeAgent(agentId: string, state: AgentState): Promise<void>;
  /** Everybody who can answer in a chat. */
  answerers(): Promise<OneAnswerer[]>;
}

export function createTalkApi(ask: Ask, chat: (chatId: string) => string): TalkApi {
  const meetings = '/v1/meetings';
  return {
    findInChat: (chatId, words, signal) =>
      ask(`${chat(chatId)}/search?${new URLSearchParams({ q: words })}`, 'GET', undefined, signal),
    previewGoBack: (chatId, messageId) => chatService.previewRevert(chatId, messageId),
    goBack: async (chatId, messageId, previewId, mode, operationId) =>
      (await chatService.revertToMessage(chatId, messageId, previewId, mode, operationId)).filesLeft,
    undoGoBack: async (chatId, operationId) => (await chatService.undoRevert(chatId, operationId)).filesLeft,
    putFilesBack: async (chatId, operationId, files) => (await chatService.putFilesBackAgain(chatId, operationId, files)).filesLeft,
    branchChat: async (chatId, messageId, id, half = 'head') => (await ask<{ conversationId: string }>(
      `${chat(chatId)}/fork`, 'POST', { messageId, half, id },
    )).conversationId,
    correctMessage: async (chatId, messageId, id, again) => (await ask<{ conversationId: string }>(
      `${chat(chatId)}/fork`, 'POST', { messageId, corrects: true, id, again },
    )).conversationId,
    dropVersion: versionId => ask(chat(versionId), 'DELETE'),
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
    }),
    secondOpinions: async chatId => (await ask<MeetingSummary[]>(`${meetings}?${new URLSearchParams({ originConversationId: chatId })}`))
      .filter(({ origin, mode, status }) =>
        origin?.conversationId === chatId && mode === 'consult' && !origin.putAway && status !== 'cancelled')
      .map(opinionOf),
    async actOnSecondOpinion(id, action) { await actionsOnOpinions[action](ask, meetingPath(id)); },
    goal: chatId => chatService.getChatGoal(chatId),
    actOnGoal: async (chatId, action) => { await chatService.updateChatGoal(chatId, action); },
    workflows: chatId => workflowService.listRuns(chatId),
    actOnWorkflow: (chatId, runId, action) => workflowService.act(chatId, runId, action),
    teams: chatId => readChatTeams(chatId),
    actOnTeam: async (teamId, action) => { await actOnTeam(teamId, action); },
    stuckHelpers: chatId => chatService.countStuckHelpers(chatId),
    async letHelpersGoOn(chatId, which) {
      const { failed } = await chatService.retrySubflowRecovery(chatId, which === 'all' ? 'deepest' : 'branch');
      if (failed.length) throw new Error(failed.map(({ error }) => error).join('\n'));
    },
    stateOfAgent: async agentId => (await personasService.list()).find(({ id }) => id === agentId)?.lifecycleState,
    async wakeAgent(agentId, state) {
      if (state === 'error') await personasService.recoverRuntime(agentId);
      else await personasService.update(agentId, { lifecycleState: 'idle' });
    },
    async answerers() {
      const [models, agents] = await Promise.all([modelService.tryLoadModels(), flowService.readFlows().then(agentsToChoose)]);
      if (!models) throw new Error('The AIs could not be loaded.');
      const names = new Map([...distinctModelNames(models), ...distinctFlowNames(agents)]);
      return [
        ...models.map(({ id, fallbackPolicy }) => ({ kind: fallbackPolicy ? 'choice' as const : 'ai' as const, id })),
        ...agents.map(({ id }) => ({ kind: 'agent' as const, id })),
      ].map(answerer => ({ ...answerer, name: names.get(answerer.id)! }));
    },
  };
}
