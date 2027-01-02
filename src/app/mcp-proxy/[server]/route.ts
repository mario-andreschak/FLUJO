import { withWorkspaceRoute } from '@/app/api/_workspace';
/**
 * FLUJO as an MCP server — per-server proxy endpoint (#17A).
 *
 * Hosts an MCP server at `/mcp-proxy/<server>` that re-exposes a single
 * downstream MCP server's tools to external MCP clients (Claude Desktop, Cursor,
 * mcp-inspector, ...). One downstream server per path → no name collisions, so
 * tool names pass through unchanged.
 *
 * Inbound transport: the official Web-standard streamable HTTP transports in
 * STATELESS mode (fresh Server+transport per request; the SDK does all protocol
 * work directly with Next.js's Web `Request`/`Response`). Both generations are
 * served: 2026-07-28 requests go to `proxyModernServer.ts`, older clients keep
 * the v1 server below. Forwarding lives in `proxyForward.ts` so it stays
 * transport-agnostic and testable.
 *
 * A localhost guard blocks the DNS-rebinding vector. Where people sign in, a
 * program shows the API token of a person and works with the rights of that person.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  isFlujoItself,
  isServerExposed,
  isLocalRequest,
  proxyListTools,
  proxyCallTool,
  proxyListResources,
  proxyListResourceTemplates,
  proxyReadResource,
  getProxyCapabilities,
  proxyGetSkill,
  proxyListSkills,
  proxyReadSkillDirectory,
} from '@/backend/services/mcp/proxyForward';
import {
  MCP_SKILLS_EXTENSION_ID,
  McpGetSkillRequestSchema,
  McpListSkillsRequestSchema,
  McpReadSkillDirectoryRequestSchema,
  type McpSkillsExtensionCapability,
} from '@/shared/types/mcp';
import { handleStatelessMcpRequest } from '@/backend/services/mcp/statelessHttpTransport';
import { handleModernProxyMcpRequest } from '@/backend/services/mcp/proxyModernServer';
import { classifyMcpHttpRequest } from '@/backend/services/mcp/mcpEraRouting';
import { createLogger } from '@/utils/logger';
import { MCP_APPS_EXTENSION_ID } from '@/backend/services/mcp/appsProtocol';
import { untilAnswered } from '@/backend/services/mcp/answerEnd';
import { holdServers } from '@/backend/services/mcp/mcpLeasePool';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { mayChangeFlujo, TOKEN_ONLY_USES } from '@/backend/services/accounts/tokenRights';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { handleKeptAppCallRequest } from '@/backend/services/fleet/keptAppCalls';

// Proxy forwarding and downstream MCP services use Node APIs — never the edge runtime.
export const runtime = 'nodejs';

const log = createLogger('app/mcp-proxy/[server]/route');
const PROXY_VERSION = '3.53.0';

function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Older clients get this sessionless v1 server; 2026-07-28 requests are served
// by proxyModernServer.ts with mandatory routing headers.
function buildProxyServer(
  serverName: string,
  skillsCapability?: McpSkillsExtensionCapability,
  appsCapability?: Record<string, unknown>,
  requestSignal?: AbortSignal,
): Server {
  const extensions = {
    ...(appsCapability
      ? { [MCP_APPS_EXTENSION_ID]: appsCapability }
      : {}),
    ...(skillsCapability
      ? { [MCP_SKILLS_EXTENSION_ID]: skillsCapability }
      : {}),
  };
  const server = new Server(
    { name: `flujo-proxy-${serverName}`, version: PROXY_VERSION },
    // The resources capability must be declared or SDK clients won't issue
    // resources/* requests at all (Tier 3: the internal "flujo" server serves
    // run-scoped resources; other exposed servers get passthrough).
    //
    // MCP Tasks (#404) is not advertised: task lifecycle handlers are absent.
    // The route wrapper admits callers, but this server does not receive their
    // authorization or establish durable caller/workspace task ownership.
    // See docs/engineering/design/mcp-tasks.md ("Server-side status").
    {
      capabilities: {
        tools: {},
        resources: {},
        ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
      },
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, req => proxyListTools(serverName, req.params?.cursor));
  server.setRequestHandler(CallToolRequestSchema, (req, extra) => {
    const signal = requestSignal ? AbortSignal.any([extra.signal, requestSignal]) : extra.signal;
    const progressToken = req.params._meta?.progressToken;
    return proxyCallTool(serverName, req.params.name, (req.params.arguments ?? {}) as Record<string, unknown>, {
      signal,
      ...(progressToken === undefined ? {} : { onProgress: progress => {
        void extra.sendNotification({ method: 'notifications/progress', params: { ...progress, progressToken } }).catch(() => {});
      } }),
    });
  });
  server.setRequestHandler(ListResourcesRequestSchema, req => proxyListResources(serverName, req.params?.cursor));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, req => proxyListResourceTemplates(serverName, req.params?.cursor));
  server.setRequestHandler(ReadResourceRequestSchema, (req) =>
    proxyReadResource(serverName, req.params.uri),
  );
  if (skillsCapability) {
    server.setRequestHandler(McpListSkillsRequestSchema, (req) =>
      proxyListSkills(serverName, req.params?.cursor),
    );
    server.setRequestHandler(McpGetSkillRequestSchema, (req) =>
      proxyGetSkill(serverName, req.params.uri),
    );
    if (skillsCapability.directoryRead === true) {
      server.setRequestHandler(McpReadSkillDirectoryRequestSchema, (req) =>
        proxyReadSkillDirectory(serverName, req.params.uri, req.params.cursor),
      );
    }
  }
  return server;
}

async function handle(request: Request, serverName: string): Promise<Response> {
  // Localhost-only posture (blocks DNS-rebinding) — v1 single-user.
  if (!isLocalRequest(request.headers.get('host'), request.headers.get('origin'))) {
    log.warn('Rejected non-local request', { serverName, host: request.headers.get('host') });
    return jsonError(403, 'Forbidden: this endpoint only accepts local requests.');
  }

  // Opt-in gate: unknown and not-exposed servers look identical (404). A linked
  // machine with the fleet `tools` scope may use every enabled server except
  // FLUJO's own (#1884, #1894).
  const principal = await readFleetPrincipal(request);
  const locked = principal && await assertUnlocked();
  if (locked) return locked;
  const kept = principal && await handleKeptAppCallRequest(request, serverName, principal);
  if (kept) return kept;
  if (!(await isServerExposed(serverName, principal ? { linkedMachine: principal.scopes } : {}))) {
    return jsonError(404, `MCP server '${serverName}' is not found or not exposed.`);
  }
  if (!mayChangeFlujo() && await isFlujoItself(serverName)) return Response.json(TOKEN_ONLY_USES, { status: 403 });

  // A connected client's request keeps the server from closing for being idle.
  return untilAnswered(() => forward(request, serverName), holdServers([serverName], 'mcp-proxy'));
}

async function forward(request: Request, serverName: string): Promise<Response> {
  const era = await classifyMcpHttpRequest(request);
  if (era === 'too-large') return jsonError(413, 'MCP request body exceeds the limit.');

  // One freshly authorized connection supplies both negotiated extensions.
  const capabilities = await getProxyCapabilities(serverName);
  if (era === 'modern') {
    try {
      return await handleModernProxyMcpRequest(request, serverName, PROXY_VERSION, capabilities);
    } catch (error) {
      log.error('Modern proxy request failed', { serverName, error });
      return jsonError(500, 'Internal proxy error.');
    }
  }
  const { skillsCapability, appsCapability } = capabilities;
  const server = buildProxyServer(serverName, skillsCapability, appsCapability, request.signal);

  try {
    return await handleStatelessMcpRequest(server, request);
  } catch (error) {
    log.error('Proxy request failed', { serverName, error });
    return jsonError(500, 'Internal proxy error.');
  }
}

interface RouteCtx {
  params: Promise<{ server: string }>;
}

async function POST_handler(request: Request, ctx: RouteCtx): Promise<Response> {
  return handle(request, (await ctx.params).server);
}

async function GET_handler(request: Request, ctx: RouteCtx): Promise<Response> {
  return handle(request, (await ctx.params).server);
}

async function DELETE_handler(request: Request, ctx: RouteCtx): Promise<Response> {
  return handle(request, (await ctx.params).server);
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
