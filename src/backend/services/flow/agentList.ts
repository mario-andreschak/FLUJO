import { chatsInList, conversationNow, openChats } from '@/backend/execution/flow/conversationList';
import { flowService } from '@/backend/services/flow';
import { findFlowUsage } from '@/backend/services/flow/flowDeletion';
import { modelService } from '@/backend/services/model';
import { getSchedulerService } from '@/backend/services/scheduler';
import { loadLastRunRecord } from '@/backend/services/scheduler/runHistory';
import { hasUltrateamEnded, listUltrateams } from '@/backend/services/ultrateam/teamStore';
import type { AgentRow, AgentUse } from '@/shared/types/agents';
import { chatStateOf, type ConversationListItem } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { standInModel } from '@/utils/shared/flowModelReplacement';

const LAST_CHATS = 5;

type Activity = Pick<AgentRow, 'usedAt' | 'state'>;

/** When each agent was last used, also by an automation that leaves no chat, and which ones work or wait right now. */
async function activityOfAgents(personas: boolean): Promise<Map<string, Activity>> {
  const [chats, automations] = await Promise.all([openChats(personas), getSchedulerService().listConfigs()]);
  const found = new Map<string, Activity>();
  await Promise.all(automations.filter(({ flowId }) => flowId).map(async ({ id, flowId }) => {
    const last = await loadLastRunRecord(id);
    if (last && last.status !== 'skipped') found.set(flowId, { usedAt: Math.max(found.get(flowId)?.usedAt ?? 0, Date.parse(last.firedAt)) });
  }));
  for (const id of chats.ids()) {
    const saved = chats.get(id);
    const chat = saved && conversationNow(saved);
    if (!chat?.flowId || chat.isTry) continue;
    const known = found.get(chat.flowId) ?? {};
    const state = chatStateOf(chat as ConversationListItem);
    found.set(chat.flowId, {
      usedAt: Math.max(known.usedAt ?? 0, chat.createdAt, chat.lastUserMessageAt ?? 0),
      state: known.state === 'needs-you' || (state !== 'needs-you' && state !== 'working') ? known.state : state,
    });
  }
  return found;
}

/** A step whose AI was deleted works with the one that stands in for it, as it does when it runs. */
function modelsOf(flow: Flow, known: readonly Model[]): Pick<AgentRow, 'models' | 'needsAi'> {
  const standIn = standInModel(known, flow.allowedModels)?.id;
  const models = flow.nodes.filter(node => node.data.type === 'process').map(node => {
    const bound = node.data.properties?.boundModel;
    if (typeof bound !== 'string' || !bound) return undefined;
    return known.some(({ id }) => id === bound) ? bound : standIn;
  });
  return { models: [...new Set(models.filter(id => id !== undefined))], needsAi: models.includes(undefined) };
}

export async function listAgents(personas: boolean): Promise<AgentRow[]> {
  const [flows, activity, models] = await Promise.all([
    flowService.loadFlows(), activityOfAgents(personas), modelService.loadModels(),
  ]);
  return flows.map(flow => ({
    id: flow.id,
    name: flow.name,
    description: flow.description,
    folder: flow.folder,
    favorite: flow.favorite,
    createdAt: flow.createdAt,
    updatedAt: flow.updatedAt,
    personaId: flow.personaOwnership?.personaId,
    ...modelsOf(flow, models),
    ...activity.get(flow.id),
  }));
}

export async function agentUse(flowId: string, personas: boolean): Promise<AgentUse | null> {
  const usage = await findFlowUsage(flowId);
  if (!usage) return null;
  const { rows } = await chatsInList({ view: 'all' }, personas);
  const own = rows.filter(row => row.flowId === flowId);
  const chatIds = new Set(own.map(({ id }) => id));
  const teams = (await listUltrateams(team => team.open && chatIds.has(team.conversationId)))
    .filter(team => !hasUltrateamEnded(team))
    .map(({ teamId, title, goal, conversationId }) => ({ teamId, name: title ?? goal, conversationId }));
  return { uses: usage.uses, teams, hasOutsidePrograms: own.some(row => row.source === 'api'), chats: own.slice(0, LAST_CHATS) };
}
