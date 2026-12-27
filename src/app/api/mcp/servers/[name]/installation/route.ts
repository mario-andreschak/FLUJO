import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { installationRefused } from '@/app/api/mcp/installations/refused';
import { endInstallation, readInstallationLog, startInstallation } from '@/backend/services/mcp/appInstallations';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { json } from '../../../_helpers';

type RouteContext = { params: Promise<{ name: string }> };

/** GET /api/mcp/servers/{name}/installation?from=N: what the programs that install the app wrote after the first N bytes. */
async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const from = Number(new URL(request.url).searchParams.get('from'));
  return json(await readInstallationLog((await params).name, Number.isSafeInteger(from) && from > 0 ? from : 0));
}

/** POST: update the app, or install and build it again. FLUJO goes on with it by itself, also after a restart. `doesNotWait` interrupts the calls of the app that still run. */
async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { kind, doesNotWait } = (body.value ?? {}) as { kind?: unknown; doesNotWait?: unknown };
  if (kind !== 'update' && kind !== 'install') return json({ error: 'kind must be "update" or "install"' }, 400);
  try {
    const { name } = await params;
    return await startInstallation(name, kind, { doesNotWait: doesNotWait === true }) ? json({ success: true }, 202) : json({ error: `There is no local app ${name}` }, 404);
  } catch (error) {
    return installationRefused(error);
  }
}

/** DELETE: stop it, or put away what it says after it ended. */
async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  await endInstallation((await params).name);
  return json({ success: true });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
