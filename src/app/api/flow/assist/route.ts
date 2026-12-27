import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import type { Flow } from '@/shared/types/flow';
import type { StepToolSuggestion, StepToolSuggestionResult } from '@/shared/types/flow/assistance';
import { suggestToolsForFlowStep } from '@/backend/services/flow/assistedAuthoring';
import { json } from '../_helpers';
import { FlowAuthoringValidationError } from '@/backend/services/flow/authoringErrors';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

function isFlow(value: unknown): value is Flow {
  return !!value && typeof value === 'object'
    && Array.isArray((value as Flow).nodes)
    && Array.isArray((value as Flow).edges);
}

function isStepToolSuggestion(value: unknown): value is StepToolSuggestion {
  return !!value && typeof value === 'object'
    && typeof (value as StepToolSuggestion).server === 'string'
    && typeof (value as StepToolSuggestion).tool === 'string'
    && typeof (value as StepToolSuggestion).reason === 'string';
}

function isStepToolSuggestionResult(value: unknown): value is StepToolSuggestionResult {
  return !!value && typeof value === 'object'
    && typeof (value as StepToolSuggestionResult).nodeId === 'string'
    && Array.isArray((value as StepToolSuggestionResult).suggestions)
    && (value as StepToolSuggestionResult).suggestions.every(isStepToolSuggestion)
    && typeof (value as StepToolSuggestionResult).proposedPrompt === 'string';
}

async function POST_handler(request: NextRequest) {
  const lock = await assertUnlocked({ openai: true });
  if (lock) return lock;
  const body = await readJsonBodyOr(request, null) as Record<string, unknown> | null;
  if (!body || !isFlow(body.flow)) return json({ error: 'A valid flow is required.' }, 400);
  const action = typeof body.action === 'string' ? body.action : '';
  try {
    if (action === 'suggest-tools') {
      if (typeof body.nodeId !== 'string' || typeof body.modelId !== 'string') {
        return json({ error: 'nodeId and modelId are required.' }, 400);
      }
      return json(await suggestToolsForFlowStep({
        flow: body.flow,
        relatedFlows: Array.isArray(body.relatedFlows) ? body.relatedFlows.filter(isFlow) : undefined,
        nodeId: body.nodeId,
        modelId: body.modelId,
        goal: typeof body.goal === 'string' ? body.goal : undefined,
        feedback: Array.isArray(body.feedback)
          ? body.feedback.filter((entry): entry is string => typeof entry === 'string')
          : undefined,
        previousSuggestion: isStepToolSuggestionResult(body.previousSuggestion)
          ? body.previousSuggestion
          : undefined,
      }));
    }
    return json({ error: 'Unknown assistance action.' }, 400);
  } catch (error) {
    if (error instanceof FlowAuthoringValidationError) return json(refusalOf(error), 422);
    return json({ error: 'Flow assistance failed. Please try again.' }, 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
