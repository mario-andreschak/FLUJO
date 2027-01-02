import compact from 'lodash/compact';
import { canGoOn, isTeamLive } from '@/frontend/components/Ultrateam/teamText';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import type { ChatStore } from '.';

/** What a person can do now with work beside the talk, in the order of its buttons. */
export interface Steer {
  name: 'chat.card.pause' | 'chat.card.goOn' | 'chat.card.stop';
  run: () => Promise<void>;
}

export const steerGoal = ({ actOnGoal }: ChatStore, chatId: string, { state }: ChatGoal): Steer[] => compact([
  state === 'active' && { name: 'chat.card.pause', run: () => actOnGoal(chatId, 'pause') },
  state === 'paused' && { name: 'chat.card.goOn', run: () => actOnGoal(chatId, 'resume') },
]);

export const steerTeam = ({ actOnTeam }: ChatStore, chatId: string, team: UltrateamView): Steer[] => compact([
  team.status === 'working' && { name: 'chat.card.pause', run: () => actOnTeam(chatId, team.teamId, { action: 'pause' }) },
  canGoOn(team) && { name: 'chat.card.goOn', run: () => actOnTeam(chatId, team.teamId, { action: 'resume' }) },
  isTeamLive(team) && { name: 'chat.card.stop', run: () => actOnTeam(chatId, team.teamId, { action: 'stop' }) },
]);

export const isWorkflowLive = ({ status }: Pick<WorkflowRunView, 'status'>): boolean => status === 'running' || status === 'paused';

export const steerWorkflow = ({ actOnWorkflow }: ChatStore, chatId: string, run: WorkflowRunView): Steer[] => compact([
  run.status === 'running' && { name: 'chat.card.pause', run: () => actOnWorkflow(chatId, run.runId, 'pause') },
  ['paused', 'stopped', 'failed'].includes(run.status) && { name: 'chat.card.goOn', run: () => actOnWorkflow(chatId, run.runId, 'continue') },
  isWorkflowLive(run) && { name: 'chat.card.stop', run: () => actOnWorkflow(chatId, run.runId, 'stop') },
]);
