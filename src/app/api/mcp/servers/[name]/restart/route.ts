import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { mcpService } from '@/backend/services/mcp';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { createLogger } from '@/utils/logger';
import { formatErrorResponse } from '@/utils/mcp/utils';
import { refusalOf } from '@/shared/refusal';
import { json } from '../../../_helpers';

const log = createLogger('app/api/mcp/servers/[name]/restart/route');

type RouteContext = { params: Promise<{ name: string }> };

/** POST /api/mcp/servers/{name}/restart: close the connection of an app and start it anew. Its settings stay as they are. */
async function POST_handler(_request: NextRequest, { params }: RouteContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const { name } = await params;
    const result = await mcpService.forceReconnect(name);
    return json(result.success ? { success: true } : { success: false, ...refusalOf(result) });
  } catch (error) {
    log.error('Error restarting an app', error);
    return json(formatErrorResponse(error), 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
