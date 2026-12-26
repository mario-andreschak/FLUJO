import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { agentDifferences } from '@/backend/services/fleet/machineChangeActions';
import { flowService } from '@/backend/services/flow';
import type { FlowVersionRecord } from '@/backend/services/flow/flowVersions';
import { VERSION_IN_USE } from '@/shared/types/flow/versions';
import { failed, json } from '../../../_helpers';

const log = createLogger('app/api/flow/[id]/versions/[versionId]/route');

type RouteContext = { params: Promise<{ id: string; versionId: string }> };

/**
 * GET /api/flow/{id}/versions/{versionId}
 * Get one archived version with its full flow definition and, in `values`,
 * every value in which the flow as it is now, or the version named in `?with=`,
 * differs from it. The id `now` stands for the flow as it is now. Using a version
 * again is a change with `keepsVersion` (`POST /api/flow/{id}/changes`), so the
 * definition it replaces becomes a version too.
 */
async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id, versionId } = await params;

    const versionOf = async (wanted: string): Promise<FlowVersionRecord | null> => {
      if (wanted !== VERSION_IN_USE) return flowService.getFlowVersion(id, wanted);
      const flow = await flowService.getFlow(id);
      return flow && { versionId: wanted, flowId: id, savedAt: flow.updatedAt ?? Date.now(), flow };
    };
    const record = await versionOf(versionId);
    if (!record) {
      return json({ error: `No version "${versionId}" of flow "${id}"` }, 404);
    }

    const other = await versionOf(new URL(request.url).searchParams.get('with') ?? VERSION_IN_USE);
    if (!other) return json({ error: `The version to compare with is gone.` }, 404);
    return json({ ...record, values: await agentDifferences(record.flow, other.flow) }, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return failed(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
