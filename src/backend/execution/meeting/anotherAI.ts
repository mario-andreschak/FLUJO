import type { CreateMeetingParticipantInput } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import type { SharedState } from '@/backend/execution/flow/types';
import { runsElsewhere } from '@/shared/a2aModels';
import { writesOnlyText } from '@/shared/mcpModelRiskAssessment';
import { isSmallModel } from '@/shared/types/model/guidance';
import { providerGroupOf } from '@/shared/types/model/providerGroups';
import { getProviderProfile } from '@/shared/types/model/provider';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { MeetingActionError } from './meetingAccess';

/** Answered when there is no second AI to ask; the chat then shows how to connect one. */
export const NO_OTHER_AI = 'no_other_ai';

/** Who made a model: `anthropic/claude-opus` over a gateway and Claude from Anthropic itself are the same company. */
function companyOf(model: Model): string {
  const [company, name] = model.name.toLowerCase().split('/');
  return name ? company : providerGroupOf(getProviderProfile(model.provider, model.adapter).id);
}

/** The model that wrote the chat's last answer, or would write the next one when there is none yet. */
async function answeringModelId(state: SharedState): Promise<string | undefined> {
  const flow = state.flowSnapshot ?? (state.flowId ? await flowService.getFlow(state.flowId) : null);
  const steps = (flow?.nodes ?? []).filter((node) => node.data?.properties?.boundModel);
  const lastStepId = state.messages.findLast((message) => message.role === 'assistant' && !message.depth)?.processNodeId;
  const step = steps.find((node) => node.id === lastStepId) ?? steps[0];
  return step?.data.properties?.boundModel as string | undefined;
}

/**
 * The best AI beside the one that answers in this chat: a favourite first, then no small one, then another company,
 * then the one that can read the most. One on another machine comes last, because that machine may be off.
 */
export function bestOtherModel(models: readonly Model[], answeringId: string | undefined): Model | undefined {
  const chosen = models.find((model) => model.id === answeringId);
  const answering = chosen?.fallbackPolicy
    ? chosen.fallbackPolicy.modelIds.map((id) => models.find((model) => model.id === id)).find(Boolean)
    : chosen;
  const drawbacks = (model: Model) => [
    runsElsewhere(model), !model.favorite, isSmallModel(model), Boolean(answering && companyOf(model) === companyOf(answering)),
  ].map(Number);
  return models
    .filter((model) => model.name !== answering?.name && !model.fallbackPolicy && model.supportsTools !== false && writesOnlyText(model))
    .toSorted((a, b) => {
      const [left, right] = [drawbacks(a), drawbacks(b)];
      const differs = left.findIndex((value, index) => value !== right[index]);
      return differs < 0 ? (b.contextWindow ?? 0) - (a.contextWindow ?? 0) : left[differs] - right[differs];
    })[0];
}

export async function anotherAIFor(state: SharedState): Promise<CreateMeetingParticipantInput> {
  const model = bestOtherModel(await modelService.loadModels(), await answeringModelId(state));
  if (!model) throw new MeetingActionError('There is no other AI to ask yet. Connect a second one, or choose an agent.', 409, NO_OTHER_AI);
  return { name: model.displayName?.trim() || model.name, modelId: model.id };
}
