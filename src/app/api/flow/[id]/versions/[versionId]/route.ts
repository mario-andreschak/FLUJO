import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { agentDifferences } from '@/backend/services/fleet/machineChangeActions';
import { flowService } from '@/backend/services/flow';
import { json } from '../../../_helpers';

const log = createLogger('app/api/flow/[id]/versions/[versionId]/route');

type RouteContext = { params: Promise<{ id: string; versionId: string }> };

/**
 * GET /api/flow/{id}/versions/{versionId}
 * Get one archived version with its full flow definition and, in `values`,
 * every value in which the flow as it is now differs from it. Using a version
 * again is a change with `keepsVersion` (`POST /api/flow/{id}/changes`), so the
 * definition it replaces becomes a version too.
 */
async function GET_handler(_request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id, versionId } = await params;

    const record = await flowService.getFlowVersion(id, versionId);
    if (!record) {
      return json({ error: `No version "${versionId}" of flow "${id}"` }, 404);
    }

    const now = await flowService.getFlow(id);
    return json({ ...record, values: now ? await agentDifferences(record.flow, now) : [] }, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
