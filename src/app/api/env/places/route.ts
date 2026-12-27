import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { maySeeStoredKeys, workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { mcpService } from '@/backend/services/mcp';
import { answerWaitingValue, waitingValues } from '@/backend/services/sharedValues/agreedPlaces';
import { placeOfApp, placeOfSignIn } from '@/backend/services/sharedValues/places';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/env/places/route');

const Answer = z.object({
  value: z.string().min(1), kind: z.enum(['app', 'ai', 'agent']), address: z.string(), mayGo: z.boolean(),
}).strict();

/** Starts the apps that stood still because a value could not go to this address. */
async function startAppsAt(address: string): Promise<void> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) return;
  await Promise.all(configs.filter(app => !app.disabled && !mcpService.getClient(app.name)
    && (placeOfApp(app).address === address || ('serverUrl' in app && placeOfSignIn(app).address === address)))
    .map(app => mcpService.connectServer(app.name)));
}

/** GET /api/env/places: the shared values that wait for a yes before they go to a new place. Empty for whoever may not answer. */
async function GET_handler() {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return NextResponse.json({ waiting: await maySeeStoredKeys() ? await waitingValues() : [] });
}

/** PUT /api/env/places: somebody who may see stored keys says whether a shared value may go to a place. */
async function PUT_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = await workspaceAdminStepRefused();
  if (refused) return refused;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body = Answer.safeParse(jsonBody.value);
  if (!body.success) return NextResponse.json({ error: 'Name the value, its place and "mayGo".' }, { status: 400 });
  const { value, kind, address, mayGo } = body.data;
  if (!await answerWaitingValue(value, { kind, address }, mayGo)) return NextResponse.json({ error: 'Nobody waits for this answer any more.' }, { status: 404 });
  if (mayGo && kind === 'app') void startAppsAt(address).catch(error => log.warn('An app that waited for a shared value could not be started', error));
  return NextResponse.json({ success: true });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
