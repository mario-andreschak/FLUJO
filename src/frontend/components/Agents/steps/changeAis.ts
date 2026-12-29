import { flowService } from '@/frontend/services/flow';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { changeStep, withAi } from './stepEdits';

export const NO_AI = '';

export interface ChangedAgent {
  before: Flow;
  after: Flow;
}

/** The AI that does a step now. A step whose AI is gone counts to the one that stands in for it, as in the list. */
function aiNow({ type, properties }: FlowNode['data'], models: readonly Model[], standIn?: Model): string | undefined {
  if (type !== 'process') return undefined;
  const bound = properties?.boundModel;
  if (typeof bound !== 'string' || !bound) return NO_AI;
  return models.some(({ id }) => id === bound) ? bound : standIn?.id ?? NO_AI;
}

/** The AI of each step that has one or needs one, in the order of the steps. */
export function aisOfSteps(agent: Pick<Flow, 'nodes' | 'allowedModels'>, models: readonly Model[]): string[] {
  const standIn = standInModel(models, agent.allowedModels);
  return agent.nodes.flatMap(({ data }) => aiNow(data, models, standIn) ?? []);
}

/** Gives the steps of all agents another AI. Steps with an AI that was not chosen stay as they are. */
export async function changeAis(ids: readonly string[], models: readonly Model[], instead: ReadonlyMap<string, Model>, onEach: (changed: ChangedAgent) => void): Promise<void> {
  for (const id of ids) {
    const before = await flowService.readFlow(id);
    if (!before) continue;
    const standIn = standInModel(models, before.allowedModels);
    const mine = before.nodes.reduce((agent, node) => {
      const now = aiNow(node.data, models, standIn);
      const model = now === undefined ? undefined : instead.get(now);
      return model && node.data.properties?.boundModel !== model.id
        ? changeStep(agent, node.id, data => withAi(data, model, models.find(item => item.id === now)))
        : agent;
    }, before);
    if (mine !== before) onEach({ before, after: await flowService.saveChanges(before, mine) });
  }
}

/** Every step has the AI again that it had before. What else was changed meanwhile stays. */
export async function takeBackAis(changed: readonly ChangedAgent[]): Promise<void> {
  for (const { before, after } of changed) await flowService.saveChanges(after, { ...after, nodes: before.nodes });
}
