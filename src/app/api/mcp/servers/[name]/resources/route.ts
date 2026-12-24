import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { mcpService } from '@/backend/services/mcp';
import { isValidConversationId } from '@/backend/services/projects/projectStore';
import { formatErrorResponse } from '@/utils/mcp/utils';
import { json } from '../../../_helpers';

const log = createLogger('app/api/mcp/servers/[name]/resources/route');

type RouteContext = { params: Promise<{ name: string }> };

/**
 * GET /api/mcp/servers/{name}/resources?conversationId=<chat>
 * List the resources and resource templates a connected MCP server publishes. With a chat,
 * FLUJO's own file server lists the files of that chat's project only.
 *
 * Responds 200 with `{ resources, resourceTemplates, error? }`. As with the tools route, a
 * disconnected server yields empty lists plus an `error` message rather than a non-2xx
 * status. A server that doesn't implement the resources capability yields empty lists and
 * no error.
 */
async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { name } = await params;
    const chat = request.nextUrl.searchParams.get('conversationId');
    const [resourcesResult, templatesResult] = await Promise.all([
      mcpService.listServerResources(name, undefined, isValidConversationId(chat) ? chat : undefined),
      mcpService.listServerResourceTemplates(name),
    ]);
    return json(
      {
        resources: resourcesResult.resources,
        resourceTemplates: templatesResult.resourceTemplates,
        error: resourcesResult.error || templatesResult.error,
      },
      200
    );
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ resources: [], resourceTemplates: [], ...formatErrorResponse(error) }, 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
