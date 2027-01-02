import { randomUUID } from 'node:crypto';
import { adoptSavedModelForDefaultAgent } from '@/backend/services/flow/defaultAgent';
import { modelService } from '@/backend/services/model';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import type { Model } from '@/shared/types/model';
import { ANY_KEY } from '@/shared/types/model/connection';
import { createLogger } from '@/utils/logger';
import { isOnThisComputer } from '@/utils/paths';
import { roomForAis } from './capability';
import { findOllama, withWholeContext } from './index';

const log = createLogger('backend/services/ollama/connect');

/** Puts an AI Ollama has into the list of AI models, with the whole context FLUJO works with. One that is there stays as it is. */
export async function connectLocalAi(name: string): Promise<Model> {
  const url = await findOllama();
  const baseUrl = `${url}/v1`;
  const ai = await withWholeContext(url, name, isOnThisComputer(url) ? await roomForAis() : undefined);
  const known = (await modelService.loadModels()).find(model =>
    model.provider === 'ollama' && model.name === ai.model && model.baseUrl === baseUrl);
  if (known) return known;
  const { model, error } = await modelService.addModel({
    id: randomUUID(),
    name: ai.model,
    displayName: name,
    description: '',
    provider: 'ollama',
    adapter: 'openai',
    baseUrl,
    ApiKey: ANY_KEY,
    promptTemplate: '',
    temperature: '0.0',
    supportsTools: true,
    contextWindow: ai.contextWindow,
    passedOnTo: ai.passedOnTo,
  });
  if (!model) throw new Error(error);
  await adoptSavedModelForDefaultAgent().catch(reason =>
    log.warn('The FLUJO agent could not adopt the new AI; the user can choose it in the agent', reason));
  await recordChange(await currentSharedEditor(), {
    kind: 'model', itemId: model.id, action: 'created', before: null, after: await loadSharedItem('model', model.id),
  });
  return model;
}
