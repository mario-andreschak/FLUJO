import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { generateFlow } from '@/backend/services/flow/generateFlow';
import { json } from '../_helpers';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/flow/generate/route');

/**
 * POST /api/flow/generate
 * Generate a draft flow from a natural-language description (issue #14).
 *
 * Body: { description: string, modelId: string, maxRepairs?: number,
 *         allowInstall?: boolean, allowSubflows?: boolean, maxDepth?: number }
 * Response: { flow, validation, flows, rootFlowId, attempts, installedServers } —
 * `flow` is the UNSAVED root draft, `flows` the whole bundle (root + auto-generated
 * subflow descendants, dependency order) each with its own validation. The caller
 * opens the root in the FlowBuilder for review and persists the bundle via the normal
 * save path (descendants first). Nothing is stored here, and nothing key-shaped is
 * ever returned (the model call runs entirely backend-side).
 *
 * allowInstall lets the generator INSTALL MCP servers from the public registry
 * (download + run third-party packages) when the flow needs missing
 * capabilities — strictly opt-in per request; installs are listed in
 * `installedServers`.
 *
 * allowSubflows lets the generator author MULTI-LEVEL flows (issue #94): subflow nodes
 * that are themselves auto-generated, up to `maxDepth` levels deep.
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const body = (await readJsonBodyOr(request, null)) as {
      description?: string;
      modelId?: string;
      maxRepairs?: number;
      allowInstall?: boolean;
      allowSubflows?: boolean;
      maxDepth?: number;
    } | null;
    if (!body || typeof body !== 'object') {
      return json({ error: 'Request body must be a JSON object' }, 400);
    }

    const result = await generateFlow({
      description: body.description ?? '',
      modelId: body.modelId ?? '',
      maxRepairs: body.maxRepairs,
      allowInstall: body.allowInstall === true,
      // Multi-level generation is the safe/default authoring mode. A caller can
      // still explicitly disable it; malformed truthy values do not enable it.
      allowSubflows: body.allowSubflows === undefined
        ? true
        : body.allowSubflows === true,
      maxDepth: body.maxDepth,
    });

    if (!result.success) {
      return json(refusalOf(result), result.statusCode);
    }
    return json(
      {
        flow: result.flow,
        validation: result.validation,
        flows: result.flows,
        rootFlowId: result.rootFlowId,
        attempts: result.attempts,
        installedServers: result.installedServers,
      },
      200
    );
  } catch (error) {
    log.error('Error handling POST request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
