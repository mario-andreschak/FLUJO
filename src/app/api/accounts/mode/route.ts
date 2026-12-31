import { listWorkspaces } from '@/utils/workspace';
import { createLogger } from '@/utils/logger';
import { readOwnerPolicy } from '@/backend/services/security/ownerPolicy';
import { disableMultiUser, enableMultiUser, mayAdminister, publicUser } from '@/backend/services/accounts/admin';
import { turnSignInOff } from '@/backend/services/security/networkExposure';
import { accountRequestUser, accountsDamagedResponse, isAtThisComputer } from '@/backend/services/accounts/requestAccess';
import { clearSessionCookieHeader, createAccountSession, sessionCookieHeader } from '@/backend/services/accounts/sessions';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { refusal } from '@/shared/refusal';
import { accountErrorResponse, adminRequired, json, readJsonObject, sameOriginChange, signInRequired } from '../_shared';

// FLUJO_INSTALLATION_WIDE_ROUTE: turns multi-user mode on or off for the whole installation (#574).

export const runtime = 'nodejs';

const log = createLogger('app/api/accounts/mode');

async function ownerPolicy() {
  const file = process.env.FLUJO_OWNER_AUTH_FILE?.trim();
  if (!file) return null;
  try {
    return await readOwnerPolicy(file);
  } catch (error) {
    log.warn('Could not read the owner policy; its tokens are not copied to the first admin.', error);
    return null;
  }
}

/**
 * `{ enabled: true, name, displayName?, password }` turns multi-user mode on
 * and signs this browser in as the first admin. `{ enabled: false }` turns it
 * off (admins only); nothing moves and everyone is signed out. While other computers can open FLUJO, that comes with a
 * new start which closes it for them; `off` says when.
 *
 * While the list of people is not there, only the person at this computer gets
 * here, and only to go on: with a name and password as the new first person, or
 * without them with the list that lies here now.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  const body = await readJsonObject(request, 2048);
  if (!body || typeof body.enabled !== 'boolean') return json({ error: 'Say whether to turn multi-user mode on or off.' }, 400);
  try {
    const state = await loadAccountsState();
    const isListGone = state.mode === 'damaged';
    if (isListGone && (!body.enabled || !isAtThisComputer(request))) return accountsDamagedResponse(state.problem, request);
    const current = isListGone ? null : await accountRequestUser(request);
    if (current) {
      if (!current.user) return signInRequired();
      if (!mayAdminister(current.user)) return adminRequired();
    }
    if (!body.enabled) {
      if (!current) await disableMultiUser(null);
      const off = current ? await turnSignInOff(current.user!.id) : 'now';
      if (off === 'given-outside') return json(refusal('REACH_GIVEN_OUTSIDE', 'Who can open FLUJO is set where FLUJO is started.'), 409);
      return off === 'now' ? json({ mode: 'off', off }, 200, { 'Set-Cookie': clearSessionCookieHeader(request) }) : json({ mode: 'on', off });
    }
    if (current) return json({ mode: 'on', user: publicUser(current.user!) });
    const { createdAdmin: admin } = await enableMultiUser(body, {
      workspaces: (await listWorkspaces()).map(workspace => workspace.name),
      ownerPolicy: await ownerPolicy(),
    });
    // Turned on again with the people from last time: they sign in as usual.
    if (!admin) return json({ mode: 'on', user: null });
    const { token } = await createAccountSession(admin, request.headers.get('user-agent'));
    return json({ mode: 'on', user: publicUser(admin) }, 200, {
      'Set-Cookie': sessionCookieHeader(request, token),
    });
  } catch (error) {
    return accountErrorResponse(error, request);
  }
}
