import { withWorkspaceRoute } from '@/app/api/_workspace';
import { isAgentCapability } from '@/shared/agentPermissions';
import { refusal } from '@/shared/refusal';
import { administratorChoice, agentPermissionsView, setAgentPermission } from '@/backend/services/agentPermissions';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

const noStore = { headers: { 'Cache-Control': 'no-store' } };

/** Which agents may use the browser and see the screen of this computer. */
async function GET_handler(request: Request) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  if (refused) return refused;
  return Response.json(await agentPermissionsView(), noStore);
}

/** Replace one permission. The screen can only be allowed from the computer itself. */
async function PUT_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { capability, everyone, agents } = (body.value ?? {}) as Record<string, unknown>;
  if (!isAgentCapability(capability) || typeof everyone !== 'boolean'
    || !Array.isArray(agents) || !agents.every(agent => typeof agent === 'string')) {
    return Response.json({ error: 'capability, everyone and agents are needed.' }, { status: 400 });
  }
  const notLocal = assertLocalRequest(request, capability === 'screen' && (everyone || agents.length > 0)
    ? { strictLoopback: true, thisComputerOnly: true } : {});
  if (notLocal) return notLocal;
  if (administratorChoice(capability)) return Response.json(refusal('set-by-administrator', 'This was given where FLUJO is started, so it cannot be changed here.'), { status: 409 });
  await setAgentPermission(capability, { everyone, agents });
  return Response.json(await agentPermissionsView(), noStore);
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
