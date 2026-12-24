import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { addStep, makeStep } from '../steps/stepEdits';

/** An agent with one AI step that has nothing in it yet but its AI. */
export function emptyAgent({ name, stepName, model }: { name: string; stepName: string; model?: Pick<Model, 'id' | 'name'> }): Flow {
  const step = makeStep('process', { label: stepName, ...(model ? { properties: { boundModel: model.id, modelName: model.name } } : {}) });
  return addStep(flowService.createNewFlow(name), step);
}
