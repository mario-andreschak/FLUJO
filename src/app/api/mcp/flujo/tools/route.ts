import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { screenUnavailable } from '@/backend/services/agentPermissions';
import { SYSTEM_SCREENSHOT_DEFINITION, systemScreenshotEnabled } from '@/backend/services/mcp/systemScreenshot';
import { json } from '@/app/api/mcp/_helpers';
import { assertBundledFlujoWorkloadAction, getAuthorizedBundledFlujoWorkloadToolNames } from '@/backend/services/security/bundledFlujoWorkload';

/** Return the current MCP tool schemas. Tool execution is split across domain routes. */
async function GET_handler(_request: Request) {
  const lock = await assertUnlocked();
  if (lock) return lock;

  const { internalToolDefinitions } = await import('@/backend/services/mcp/internalTools');
  await assertBundledFlujoWorkloadAction('listTools', 'GET', '/api/mcp/flujo/tools');
  const allowed = getAuthorizedBundledFlujoWorkloadToolNames();
  const tools = internalToolDefinitions();
  if (allowed) return json({ tools: tools.filter(tool => allowed.includes(tool.name)) }, 200);
  const offersScreen = !systemScreenshotEnabled() && !screenUnavailable();
  return json({ tools: offersScreen ? [...tools, SYSTEM_SCREENSHOT_DEFINITION] : tools }, 200);
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
