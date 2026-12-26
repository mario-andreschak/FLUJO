import { accountRequestUser } from '@/backend/services/accounts/requestAccess';
import { devicesOf, endDevices } from '@/backend/services/accounts/sessions';
import { forgetPhonesOf } from '@/backend/services/phones';
import { isSessionWith } from '@/backend/services/phones/whoHears';
import { accountErrorResponse, json, multiUserOff, readJsonObject, sameOriginChange, signInRequired } from '../_shared';

// FLUJO_INSTALLATION_WIDE_ROUTE: where each person is signed in to a multi-user installation (#574).

export const runtime = 'nodejs';

/** Where the signed-in person is signed in. */
export async function GET(request: Request): Promise<Response> {
  try {
    const current = await accountRequestUser(request);
    if (!current) return multiUserOff();
    if (!current.user) return signInRequired();
    return json({ devices: await devicesOf(current.user, request) });
  } catch (error) {
    return accountErrorResponse(error);
  }
}

/** Sign the person out on one device: `{ id }`, or on all but this one: `{ others: true }`. */
export async function DELETE(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  try {
    const current = await accountRequestUser(request);
    if (!current) return multiUserOff();
    if (!current.user) return signInRequired();
    const body = await readJsonObject(request);
    const which = body?.others === true ? { otherThan: request } : typeof body?.id === 'string' ? { id: body.id } : undefined;
    if (!which) return json({ error: 'Say which device to sign out.' }, 400);
    const ended = (await endDevices(current.user.id, which)).map(isSessionWith);
    if (ended.length) await forgetPhonesOf(owner => ended.some(isIt => isIt(owner)));
    return json({ signedOut: ended.length });
  } catch (error) {
    return accountErrorResponse(error);
  }
}
