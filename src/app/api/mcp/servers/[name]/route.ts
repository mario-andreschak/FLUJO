import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { mcpService } from '@/backend/services/mcp';
import { currentServerName } from '@/backend/services/mcp/appNames';
import { MCPServerConfig } from '@/shared/types/mcp';
import { formatErrorResponse } from '@/utils/mcp/utils';
import { checkBaseRevision, currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import { parseDeletePlan } from '@/shared/types/deletePlan';
import { json, getServerConfigByName, redactServerConfig, validateServerName, withoutSignIn } from '../../_helpers';
import { readJsonBody, readJsonBodyOr } from '@/utils/http/jsonBody';

const log = createLogger('app/api/mcp/servers/[name]/route');

type RouteContext = { params: Promise<{ name: string }> };

/**
 * GET /api/mcp/servers/{name}
 * Get a single MCP server configuration by name (with secrets redacted for the browser).
 */
async function GET_handler(_request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { name } = await params;
    const { config, error } = await getServerConfigByName(name);

    if (error) {
      return json({ error }, 500);
    }
    if (!config) {
      return json({ error: `Server "${name}" not found` }, 404);
    }

    return json(redactServerConfig(config), 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json(formatErrorResponse(error), 500);
  }
}

/**
 * PUT /api/mcp/servers/{name}
 * Update an existing MCP server configuration. The body may be a partial config; the
 * provided fields are merged onto the stored config. The path name identifies which
 * server to update. Saving the config also drives the connection state (a server with
 * `disabled: false` is (re)connected, `disabled: true` is disconnected).
 *
 * A body `name` that differs from the path triggers a rename and is validated.
 */
async function PUT_handler(request: NextRequest, { params }: RouteContext) {
  // Local-only: a PUT can persist an arbitrary `command` that the MCP manager
  // later spawns, so reject cross-origin / DNS-rebinding callers first (#141).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { name } = await params;
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const updates = jsonBody.value as Partial<MCPServerConfig>;

    if (!updates || typeof updates !== 'object') {
      return json({ error: 'A config body is required' }, 400);
    }

    // Only validate when the body renames the server; existing names predate validation
    // and must keep working untouched.
    if (typeof updates.name === 'string' && updates.name !== name) {
      const nameError = validateServerName(updates.name);
      if (nameError) {
        return json({ error: nameError }, 400);
      }
    }

    // Multi-user mode (#575): refuse to silently replace a newer save by
    // someone else. `editor` is null while the mode is off.
    const editor = await currentSharedEditor();
    const before = editor ? await loadSharedItem('mcp-server', name) : null;
    const conflict = await checkBaseRevision(request, editor, 'mcp-server', name, before);
    if (conflict) return conflict;

    const result = await mcpService.updateServerConfig(name, withoutSignIn(updates));

    if ('error' in result) {
      const errMsg = typeof result.error === 'string' ? result.error : '';
      const status = result.statusCode === 403
        ? 403
        : errMsg.includes('not found')
          ? 404
          : 400;
      log.warn(`Error updating config for ${name}:`, result.error);
      return json({ error: result.error, ...(result.errorCode ? { code: result.errorCode } : {}) }, status);
    }
    if (editor) {
      const finalName = 'transport' in result ? result.name : name;
      await recordChange(editor, { kind: 'mcp-server', itemId: finalName, action: 'saved', before,
        after: await loadSharedItem('mcp-server', finalName) });
    }

    log.info(`Successfully updated config for ${name}`);
    return json('transport' in result ? redactServerConfig(result) : result, 200);
  } catch (error) {
    log.error('Error handling PUT request', error);
    return json(formatErrorResponse(error), 500);
  }
}

/**
 * DELETE /api/mcp/servers/{name}
 * Move an MCP server configuration to the trash; the answer says in `deleted`
 * what that did, with the `trashId` to restore. Chats at work keep the server
 * until they end; flows and Personas that use it go on without it. To change
 * them first, send `{ plan: { choices: { [place key]: { replaceWith: <server
 * name> } | { remove: true } } } }` (200 with `summary`); when the plan no
 * longer covers every place the answer is 409 `MCP_SERVER_IN_USE` with all of
 * them.
 */
async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  // Local-only: this is a state-mutating route, so reject cross-origin /
  // DNS-rebinding callers first (#141).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const name = await currentServerName((await params).name);
    const plan = parseDeletePlan(await readJsonBodyOr(request, null));
    if (plan === 'invalid') {
      return json({ success: false, error: 'The choices for deleting this app could not be read.' }, 400);
    }

    // Loaded on use: it reaches flows, Personas and automations, which reading a config never needs.
    const {
      deleteMcpServerAndMoveUses,
      findMcpServerUsage,
      mcpServerDeleteTouchesPersonas,
      mcpServerInUseBody,
    } = await import('@/backend/services/mcp/serverDeletion');
    const usage = plan && await findMcpServerUsage(name);
    // Changing a Persona's automation needs the same access as its own page.
    if (usage && mcpServerDeleteTouchesPersonas(usage).personaAutomations) {
      const notLoopback = assertLocalRequest(request, { strictLoopback: true });
      if (notLoopback) return notLoopback;
    }

    const outcome = await deleteMcpServerAndMoveUses(name, plan, await currentSharedEditor());
    switch (outcome.status) {
      case 'not-found':
        return json({ success: false, error: `Server "${name}" not found` }, 404);
      case 'in-use':
        return json({ success: false, ...mcpServerInUseBody(outcome.usage, outcome.changed) }, 409);
      case 'refused':
        return json({ success: false, error: outcome.error, code: 'MCP_SERVER_DELETE_REFUSED' }, 409);
      case 'deleted':
        log.info(`Successfully deleted config for ${name}`);
        return json({ success: true, deleted: outcome.deleted, ...(plan ? { summary: outcome.summary } : {}) }, 200);
    }
  } catch (error) {
    log.error('Error handling DELETE request', error);
    return json({ success: false, ...formatErrorResponse(error) }, 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
