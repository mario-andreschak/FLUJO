import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextResponse } from 'next/server';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { isDirectModelCallsEnabled } from '@/backend/services/workspace/modelAccess';
import { modelApiName } from '@/shared/types/model/apiName';
import { flowApiName } from '@/shared/types/flow/apiName';
import { createLogger } from '@/utils/logger';
import { compatibilityErrorResponse } from '../_errors';

const log = createLogger('app/v1/models/route');

async function GET_handler(_request: Request) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;

  try {
    log.info('Fetching flows and models for models endpoint');

    // Use the same collection/migration path as saved agents and execution.
    const flows = await flowService.loadFlows();
    log.debug('Flows loaded successfully', { count: flows.length });

    // Transform flows into the required format
    const flowEntries = flows.map(flow => ({
      id: `flow-${flowApiName(flow)}`,
      object: 'model'
    }));
    log.debug('Transformed flows into models', { modelCount: flowEntries.length });

    // Also expose configured FLUJO models as `model-<displayName || name>`.
    //
    // SECURITY: strict whitelist projection — only `id` and `object` are ever
    // serialized. Never spread the Model record here: it carries `ApiKey`,
    // `baseUrl`, `promptTemplate` and other provider/adapter internals that
    // must never leave the backend.
    //
    // Several models may have the same name for people; `modelApiName`
    // means exactly one of them. See ModelService.generateChatCompletion for the
    // matching resolution logic on /v1/chat/completions.
    let modelEntries: { id: string; object: string }[] = [];
    try {
      // A switched-off workspace does not advertise what it would refuse. An
      // unreadable setting takes the catch below, which lists flows only. Models
      // outside apps may not use (Antigravity on the computer's Google sign-in)
      // are not advertised either.
      const models = await isDirectModelCallsEnabled() ? await modelService.loadModelsFor('outside-app') : [];
      modelEntries = models.filter(modelApiName).map(model => ({
        id: model.fallbackPolicy ? model.name : `model-${modelApiName(model)}`,
        object: 'model',
      }));
      log.debug('Transformed configured models into model entries', { modelCount: modelEntries.length });
    } catch (modelError) {
      // Model storage failure must not break flow listing — degrade gracefully.
      log.error('Failed to load configured models for models endpoint; returning flows only', modelError);
      modelEntries = [];
    }

    // Return the models in the OpenAI format
    log.info('Returning models in OpenAI format', {
      flowCount: flowEntries.length,
      modelCount: modelEntries.length
    });
    return NextResponse.json({
      object: 'list',
      data: [...flowEntries, ...modelEntries]
    });
  } catch (error) {
    log.error('Error fetching models', error);
    return NextResponse.json(
      { 
        error: {
          message: 'Failed to fetch models',
          type: 'internal_error',
          code: 'internal_error'
        }
      },
      { status: 500 }
    );
  }
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): Promise<Response>;
export function GET(request: Request): Promise<Response>;
export async function GET(request: Request = new Request('http://localhost/v1/models')): Promise<Response> {
  return compatibilityErrorResponse(request, await GET_workspaceRoute(request));
}
