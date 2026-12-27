import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { improveFlow } from '@/backend/services/flow/generateFlow';
import { Flow } from '@/shared/types/flow';
import { json } from '../_helpers';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/flow/improve/route');

/**
 * POST /api/flow/improve
 * Revise an EXISTING flow from a natural-language change request (issue #99).
 *
 * Body: { flow: Flow, relatedFlows?: Flow[], description: string, modelId: string,
 *         maxRepairs?: number, allowInstall?: boolean }
 * Response: { flow, validation, flows, rootFlowId, attempts, installedServers } —
 * `flow` is the UNSAVED revised draft (same id as the flow that was sent, so the builder
 * applies it in place for review). `flows` also carries any unsaved related subflows
 * supplied by the caller, in dependency order. Nothing is persisted here, and nothing
 * key-shaped is ever returned (the model call runs entirely backend-side).
 *
 * `allowInstall` lets the improver INSTALL MCP servers from the public registry (download +
 * run third-party packages) when the requested change needs a missing capability — strictly
 * opt-in per request; installs are listed in `installedServers`.
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const body = (await readJsonBodyOr(request, null)) as {
      flow?: Flow;
      relatedFlows?: Flow[];
      description?: string;
      modelId?: string;
      maxRepairs?: number;
      allowInstall?: boolean;
    } | null;
    if (!body || typeof body !== 'object') {
      return json({ error: 'Request body must be a JSON object' }, 400);
    }
    const flow = body.flow;
    if (
      !flow ||
      typeof flow !== 'object' ||
      !Array.isArray((flow as Flow).nodes) ||
      !Array.isArray((flow as Flow).edges)
    ) {
      return json({ error: 'A valid flow to improve is required' }, 400);
    }
    if (typeof body.description !== 'string' || !body.description.trim()) {
      return json({ error: 'A change description is required' }, 400);
    }
    if (typeof body.modelId !== 'string' || !body.modelId.trim()) {
      return json({ error: 'A generator model id is required' }, 400);
    }
    if (
      body.relatedFlows !== undefined &&
      (
        !Array.isArray(body.relatedFlows) ||
        body.relatedFlows.some((related) => (
          !related ||
          typeof related !== 'object' ||
          !Array.isArray(related.nodes) ||
          !Array.isArray(related.edges)
        ))
      )
    ) {
      return json({ error: 'relatedFlows must contain valid flows' }, 400);
    }

    const result = await improveFlow({
      flow: flow as Flow,
      relatedFlows: body.relatedFlows,
      description: body.description,
      modelId: body.modelId,
      maxRepairs: body.maxRepairs,
      allowInstall: body.allowInstall === true,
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
