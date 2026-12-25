import { withWorkspaceRoute } from '@/app/api/_workspace';
import { mcpService } from '@/backend/services/mcp';
import { withInstallations } from '@/backend/services/mcp/appInstallations';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { createLogger } from '@/utils/logger';
import { formatErrorResponse } from '@/utils/mcp/utils';
import { json } from '../_helpers';

const log = createLogger('app/api/mcp/status/route');

/** GET /api/mcp/status: how every app is doing, by name. */
async function GET_handler() {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return json(await withInstallations(await mcpService.getAllServerStatuses()));
  } catch (error) {
    log.error('Error reading the status of all apps', error);
    return json(formatErrorResponse(error), 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
