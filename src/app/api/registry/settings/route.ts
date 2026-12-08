import { withWorkspaceRoute } from '@/app/api/_workspace';
/**
 * Registry base-URL settings (issue #197).
 *
 *   GET  -> { baseUrl, usingDefault, defaultUrl }
 *   POST -> { baseUrl }   (blank clears the override; validated as http(s) URL)
 *
 * No secrets here, but kept local-only + unlock-gated for parity with the rest
 * of the registry surface. NOT on the middleware public allow-list.
 */
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { getSettings, saveSettings } from '@/backend/services/registry';
import { createLogger } from '@/utils/logger';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/registry/settings/route');

async function GET_handler(_request: Request) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  try {
    return NextResponse.json(await getSettings());
  } catch (err) {
    log.error('Failed to read registry settings', err);
    return NextResponse.json({ error: 'Failed to read registry settings' }, { status: 500 });
  }
}

async function POST_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: unknown = jsonBody.value;
  const baseUrl = typeof (body as Record<string, unknown>)?.baseUrl === 'string'
    ? ((body as Record<string, unknown>).baseUrl as string)
    : '';

  try {
    const result = await saveSettings(baseUrl);
    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (err) {
    log.error('Failed to save registry settings', err);
    return NextResponse.json({ success: false, error: 'Failed to save registry settings' }, { status: 500 });
  }
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
export const POST = withWorkspaceRoute(POST_handler);
