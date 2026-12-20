// The model a call uses: the admitted or saved one, with the chat's own settings on top.
import { modelService } from '@/backend/services/model';
import type { ModelCatalogAdmission } from '@/backend/services/model/catalogAdmission';
import {
  applyModelOverrides, resolveModelAdapter,
  type ConversationModelOverrides, type Model, type ModelAdapter, type ModelProvider,
} from '@/shared/types/model';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/handlers/callModel');

export interface CallModelSource {
  modelCatalogAdmission?: ModelCatalogAdmission;
  modelOverrides?: ConversationModelOverrides;
}

export async function loadCallModel(modelId: string, source: CallModelSource = {}): Promise<Model | null> {
  const model = source.modelCatalogAdmission?.model ?? await modelService.getModel(modelId);
  return model ? applyModelOverrides(model, source.modelOverrides) : null;
}

export interface CallModelFacts {
  technicalName: string;
  isFallbackPolicy: boolean;
  maxTurns?: number;
  maxTokens?: number;
  reasoningEffort?: Model['reasoningEffort'];
  adapter?: ModelAdapter;
  contextWindow?: number;
  compactionThreshold?: number;
  compactionThresholdPercent?: number;
  provider?: ModelProvider;
  summaryParameters?: string[];
}

/** What a call needs to know about its model before it runs. A model that cannot be read leaves the defaults. */
export async function loadCallModelFacts(modelId: string, source: CallModelSource): Promise<CallModelFacts> {
  try {
    const model = await loadCallModel(modelId, source);
    if (model) {
      return {
        technicalName: model.name,
        isFallbackPolicy: Boolean(model.fallbackPolicy),
        maxTurns: model.maxTurns,
        maxTokens: model.maxTokens,
        reasoningEffort: model.reasoningEffort,
        adapter: resolveModelAdapter(model.provider, model.adapter),
        contextWindow: model.contextWindow,
        compactionThreshold: model.compactionThreshold,
        compactionThresholdPercent: model.compactionThresholdPercent,
        provider: model.provider,
        // These routes already have intrinsic structured-summary support. Keep
        // their persisted projection identity stable when refreshing metadata.
        summaryParameters: model.adapter === 'codex-cli' || (model.provider === 'openrouter' && model.name === 'openrouter/free')
          ? undefined : model.supportedParameters,
      };
    }
  } catch (error) {
    log.warn(`Failed to fetch model information for prefix: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { technicalName: '', isFallbackPolicy: false };
}
