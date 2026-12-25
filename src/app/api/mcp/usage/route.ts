import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readAppUsage } from '@/backend/services/mcp/appUsage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { formatErrorResponse } from '@/utils/mcp/utils';
import { json } from '../_helpers';

const log = createLogger('app/api/mcp/usage/route');

/** GET /api/mcp/usage: the agents and the switched-on automations that use each app, by the name of the app. */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return json(await readAppUsage({
      personas: assertLocalRequest(request) === null,
      personaAutomations: assertLocalRequest(request, { strictLoopback: true, ownerGate: true }) === null,
    }));
  } catch (error) {
    log.error('Error reading what uses the apps', error);
    return json(formatErrorResponse(error), 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
