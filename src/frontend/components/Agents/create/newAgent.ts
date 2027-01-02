import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { answersNewChats } from '@/shared/types/model/newChats';
import { addApp, addStep, makeStep } from '../steps/stepEdits';

export interface FirstStep {
  name: string;
  model?: Pick<Model, 'id' | 'name'>;
  instructions?: string;
  apps?: readonly Parameters<typeof addApp>[2][];
}

/** The AI a new agent has before somebody chooses one. It can use apps, when there is one that can. */
export const aiOfNewAgent = (models: readonly Model[]): Model | undefined => answersNewChats(models) ?? models[0];

/** An agent with one AI step, ready to be changed. */
export function newAgent(name: string, { name: label, model, instructions, apps = [] }: FirstStep): Flow {
  const step = makeStep('process', { label, properties: {
    ...(model ? { boundModel: model.id, modelName: model.name } : {}),
    ...(instructions ? { promptTemplate: instructions } : {}),
  } });
  return apps.reduce((agent, app) => addApp(agent, step.id, app), addStep(flowService.createNewFlow(name), step));
}
