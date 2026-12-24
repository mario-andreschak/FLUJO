import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { mcpService } from '@/backend/services/mcp';
import { listLinks } from '@/backend/services/fleet/links';
import { shownServerNames } from '@/backend/services/fleet/fleetServerNames';
import { MCPServerConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import { formatErrorResponse } from '@/utils/mcp/utils';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { maskServerHeaders } from '@/utils/mcp/headers';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import { json, validateServerName } from '../_helpers';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/mcp/servers/route');

/**
 * Never let a stored OAuth client secret reach the browser. Mirrors how model API keys are
 * masked: a saved secret is replaced with MASKED_API_KEY (which the save path interprets as
 * "keep the existing secret"), while a "${global:VAR}" binding is left intact so the edit UI
 * can show that it's bound. Encrypted/plaintext secret material is never sent out.
 */
function redactServerConfig(config: MCPServerConfig): MCPServerConfig {
  if (config.transport !== 'streamable' && config.transport !== 'sse') {
    return config;
  }
  const streamable = config as MCPStreamableConfig;
  // Mask any secret custom headers (#84) — a saved secret header value never reaches the
  // browser; global-variable bindings are left intact so the editor can show "bound".
  const redacted = { ...streamable, headers: maskServerHeaders(streamable.headers) } as MCPStreamableConfig;
  const secret = redacted.oauthClientSecret;
  if (secret && !secret.startsWith('${global:')) {
    redacted.oauthClientSecret = MASKED_API_KEY;
  }
  return redacted as MCPServerConfig;
}

/**
 * GET /api/mcp/servers
 * List all MCP server configurations (with secrets redacted for the browser).
 */
async function GET_handler(_request: Request) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  log.debug('Entering GET method');
  try {
    const [configs, links] = await Promise.all([
      mcpService.loadServerConfigs(),
      listLinks().catch(error => {
        log.warn('Could not read Fleet names for the app list', error);
        return [];
      }),
    ]);
    if (!Array.isArray(configs)) {
      return json({ error: configs.error || 'Failed to load server configs' }, 500);
    }
    const shownNames = shownServerNames(configs, links);
    return json(configs.map(config => {
      const shownName = shownNames.get(config.name);
      return { ...redactServerConfig(config), shownName: shownName === config.name ? undefined : shownName };
    }), 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json(formatErrorResponse(error), 500);
  }
}

/**
 * POST /api/mcp/servers
 * Create a new MCP server configuration. The request body is the server config.
 */
async function POST_handler(request: NextRequest) {
  // Local-only: this route persists an arbitrary `command` that the MCP manager
  // later spawns, so reject cross-origin / DNS-rebinding callers first (#141).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  log.debug('Entering POST method');
  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const config = jsonBody.value as MCPServerConfig;

    if (!config || typeof config !== 'object') {
      return json({ error: 'A server config is required' }, 400);
    }

    const nameError = validateServerName(config.name);
    if (nameError) {
      return json({ error: nameError }, 400);
    }

    // POST keeps create semantics: a taken name is refused in the same turn as the save (use PUT to update).
    const result = await mcpService.updateServerConfig(config.name, config, { createOnly: true });
    if ('error' in result) {
      log.warn(`Error creating config for ${config.name}:`, result.error);
      return json({ error: result.error }, result.statusCode === 409 || result.statusCode === 500 ? result.statusCode : 400);
    }

    // Multi-user mode (#575): the change history starts with who made it.
    const editor = await currentSharedEditor();
    if (editor) {
      await recordChange(editor, { kind: 'mcp-server', itemId: config.name, action: 'created', before: null,
        after: await loadSharedItem('mcp-server', config.name) });
    }
    log.info(`Successfully created config for ${config.name}`);
    return json(result, 201);
  } catch (error) {
    log.error('Error handling POST request', error);
    return json(formatErrorResponse(error), 500);
  }
}


// Workspaces (#406): MCP configs and clones are workspace-owned, so the same
// server name can exist independently in two workspaces.
const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
export const POST = withWorkspaceRoute(POST_handler);
