import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { currentAdmin } from '@/backend/services/accounts/appsForEverybody';
import { mcpService } from '@/backend/services/mcp';
import { appCalled } from '@/backend/services/mcp/appNames';
import { answerForPeople } from '@/backend/services/mcp/appUse';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { json } from '../../../_helpers';

type RouteContext = { params: Promise<{ name: string }> };

const Answer = z.object({ answer: z.enum(['open', 'close', 'seen']) }).strict();

/** PUT /api/mcp/servers/{name}/people: an admin opens an app that reaches the whole computer for everybody in this workspace, or takes that back. */
async function PUT_handler(request: NextRequest, { params }: RouteContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  if (!await currentAdmin()) return json({ success: false, error: 'Only an admin decides who may use this app.' }, 403);
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body = Answer.safeParse(jsonBody.value);
  if (!body.success) return json({ success: false, error: 'Say "open", "close" or "seen" as answer.' }, 400);
  const { name } = await params;
  const configs = await mcpService.loadServerConfigs();
  const config = Array.isArray(configs) ? appCalled(configs, name) : undefined;
  if (!config || !await answerForPeople(config, body.data.answer)) return json({ success: false, error: 'This app is not one that an admin opens for everybody.' }, 404);
  return json({ success: true });
}

export const PUT = withWorkspaceRoute(PUT_handler);
