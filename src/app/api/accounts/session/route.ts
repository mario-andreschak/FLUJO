import { publicUser } from '@/backend/services/accounts/admin';
import { ensurePersonalWorkspace } from '@/backend/services/accounts/personalWorkspace';
import { accountRequestUser } from '@/backend/services/accounts/requestAccess';
import { clearSessionCookieHeader, endAccountSession, sessionCookieHeader } from '@/backend/services/accounts/sessions';
import { forgetPhonesOf } from '@/backend/services/phones';
import { isSessionOf } from '@/backend/services/phones/whoHears';
import { changeOwnPassword, SignInError, signIn } from '@/backend/services/accounts/signIn';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { getInstallMode } from '@/utils/paths';
import { accountErrorResponse, json, multiUserOff, readJsonObject, sameOriginChange, signInRequired } from '../_shared';

// FLUJO_INSTALLATION_WIDE_ROUTE: signs people in and out of a multi-user installation (#574).

export const runtime = 'nodejs';

/** Whether sign-in is on here, and who is signed in. Works while signed out. */
export async function GET(request: Request): Promise<Response> {
  try {
    const state = await loadAccountsState();
    if (state.mode === 'damaged') return json({ mode: 'damaged', user: null });
    if (state.mode === 'off') return json({ mode: 'off', user: null });
    const current = await accountRequestUser(request);
    return json({ mode: 'on', user: current?.user ? publicUser(current.user) : null, installMode: getInstallMode() });
  } catch (error) {
    return accountErrorResponse(error);
  }
}

function signInErrorResponse(error: unknown): Response {
  if (!(error instanceof SignInError)) return accountErrorResponse(error);
  return json({ error: error.message, code: error.code }, error.status,
    error.retryAfterMs > 0 ? { 'Retry-After': String(Math.ceil(error.retryAfterMs / 1000)) } : {});
}

/** Sign in with a name and password. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  const body = await readJsonObject(request, 2048);
  if (!body) return json({ error: 'Send a name and a password.' }, 400);
  try {
    const { token, user } = await signIn(body.name, body.password, request.headers.get('user-agent'));
    const workspace = await ensurePersonalWorkspace(user);
    return json({ user: publicUser(user), ...(workspace ? { createdWorkspace: workspace } : {}) }, 200, {
      'Set-Cookie': sessionCookieHeader(request, token),
    });
  } catch (error) {
    return signInErrorResponse(error);
  }
}

/** The signed-in person replaces their own password: `{ oldPassword, password }`. Their other sign-ins end. */
export async function PATCH(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  const body = await readJsonObject(request, 2048);
  if (!body) return json({ error: 'Send the old and the new password.' }, 400);
  try {
    const current = await accountRequestUser(request);
    if (!current) return multiUserOff();
    if (!current.user) return signInRequired();
    const { token, user } = await changeOwnPassword(current.user, body.oldPassword, body.password, request.headers.get('user-agent'));
    return json({ user: publicUser(user) }, 200, {
      'Set-Cookie': sessionCookieHeader(request, token),
    });
  } catch (error) {
    return signInErrorResponse(error);
  }
}

/** Sign out this browser. */
export async function DELETE(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  try {
    await endAccountSession(request);
    await forgetPhonesOf(isSessionOf(request));
    return json({ signedIn: false }, 200, { 'Set-Cookie': clearSessionCookieHeader(request) });
  } catch (error) {
    return accountErrorResponse(error);
  }
}
