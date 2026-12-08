import { withWorkspaceRoute } from '@/app/api/_workspace';
/**
 * Registry account auth (issue #197): sign up / log in / log out / status.
 *
 *   GET    -> masked account status
 *   POST   -> { action: 'signup' | 'login', email, password, handle? } (handle required for signup)
 *   DELETE -> log out (clears stored tokens)
 *
 * Local-only + unlock-gated (secrets at rest). NOT on the middleware public
 * allow-list. Passwords are never logged.
 */
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { authenticate, getAccountStatus, logout } from '@/backend/services/registry';
import type { RegistryAuthAction } from '@/shared/types/registry';
import { createLogger } from '@/utils/logger';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/registry/auth/route');

async function GET_handler(_request: Request) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  try {
    return NextResponse.json(await getAccountStatus());
  } catch (err) {
    log.error('Failed to read account status', err);
    return NextResponse.json({ error: 'Failed to read account status' }, { status: 500 });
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

  const raw = (body ?? {}) as Record<string, unknown>;
  const action = raw.action;
  const email = typeof raw.email === 'string' ? raw.email.trim() : '';
  const password = typeof raw.password === 'string' ? raw.password : '';
  const handle = typeof raw.handle === 'string' ? raw.handle.trim() : '';

  if (action !== 'signup' && action !== 'login') {
    return NextResponse.json({ error: "action must be 'signup' or 'login'" }, { status: 400 });
  }
  if (!email || !password) {
    return NextResponse.json({ error: 'email and password are required' }, { status: 400 });
  }
  if (action === 'signup' && !handle) {
    return NextResponse.json({ error: 'handle is required for signup' }, { status: 400 });
  }

  try {
    const result = await authenticate(email, password, action as RegistryAuthAction, handle);
    const httpStatus = result.status === 'error' ? 400 : 200;
    return NextResponse.json(result, { status: httpStatus });
  } catch (err) {
    log.error(`Failed to ${action}`, err);
    return NextResponse.json({ error: 'Authentication request failed' }, { status: 500 });
  }
}

async function DELETE_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  try {
    await logout();
    return NextResponse.json({ success: true });
  } catch (err) {
    log.error('Failed to log out', err);
    return NextResponse.json({ error: 'Failed to log out' }, { status: 500 });
  }
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
