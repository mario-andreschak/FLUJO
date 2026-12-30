import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetRoute } from '@/backend/services/fleet/answers';
import { assertRelayTokenHeld } from '@/backend/services/fleet/relayHolders';
import { relay, relayMcpPath } from '@/backend/services/fleet/use';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string; server: string }> };

/**
 * Tool server relay (#1884): a streamable-HTTP tool server created by "use here" talks MCP to this route, which
 * passes every request to the linked machine's `/mcp-proxy/[server]` (scope `tools`) and streams the answer back.
 */
async function handle(request: Request, { params }: Params): Promise<Response> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Relaying a tool server call to another machine', async () => {
    const { machineId, server } = await params;
    checkMachineId(machineId);
    const { search } = new URL(request.url, 'http://fleet.invalid');
    const path = `${relayMcpPath(server)}${search}`;
    await assertRelayTokenHeld(request, machineId, { kind: 'tool-server', server });
    return relay(machineId, request, path);
  });
}

async function GET_handler(request: Request, context: Params) {
  return handle(request, context);
}

async function POST_handler(request: Request, context: Params) {
  return handle(request, context);
}

async function DELETE_handler(request: Request, context: Params) {
  return handle(request, context);
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
