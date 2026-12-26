import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { ModelCatalogAdmission } from '@/backend/services/model/catalogAdmission';
import type { Model } from '@/shared/types/model';

interface Step {
  conversationId?: string;
  nodeId?: string;
  nodeName?: string;
  modelCatalogAdmission?: ModelCatalogAdmission;
}

/** The chat shows which step is at work and with which AI, also when that one answers instead of another. */
export function tellWhoAnswers({ conversationId, nodeId, nodeName, modelCatalogAdmission }: Step = {}, model: Model): void {
  if (!conversationId || !nodeId) return;
  const asked = modelCatalogAdmission?.asked;
  executionEventBus.emitterFor(conversationId)({
    type: 'model:start', node: { nodeId, nodeName }, model: model.displayName || model.name,
    ...(asked && asked.id !== model.id ? { insteadOf: asked.name } : {}),
  });
}
