import { isOwnerCredentialBoundModel, type Model } from '@/shared/types/model/model';
import { resolveModelAdapter } from '@/shared/types/model/provider';

/**
 * Whether an AI can take part in tests of agents. Two kinds cannot: one that answers with pictures or sound, and one
 * that brings its own file and command tools, which a test could not hold back. A choice between several AIs can when
 * each of them can.
 */
export function harnessModelUsable(model: Model, models: readonly Model[]): boolean {
  if (model.fallbackPolicy) {
    return model.fallbackPolicy.modelIds.every(id => {
      const member = models.find(item => item.id === id);
      return member && !member.fallbackPolicy && harnessModelUsable(member, models);
    });
  }
  return !isOwnerCredentialBoundModel(model)
    && !model.outputModalities?.some(kind => kind !== 'text')
    && resolveModelAdapter(model.provider, model.adapter) !== 'antigravity-cli';
}
