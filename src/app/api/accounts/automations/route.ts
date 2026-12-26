import { accountRequestUser } from '@/backend/services/accounts/requestAccess';
import { takeOverAutomationsOf, waitingAutomationsOf } from '@/backend/services/accounts/waitingAutomations';
import type { AccountPrincipal } from '@/shared/types/accounts';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { accountErrorResponse, json, multiUserOff, readJsonObject, sameOriginChange, signInRequired } from '../_shared';

// FLUJO_INSTALLATION_WIDE_ROUTE: a person can have set up automations in several workspaces (#575).

export const runtime = 'nodejs';

async function asker(request: Request): Promise<AccountPrincipal | Response> {
  const current = await accountRequestUser(request);
  if (!current) return multiUserOff();
  return current.principal ?? signInRequired();
}

/** `?userId=`: how many automations of this person wait, and how many of them the asker may take over. */
export async function GET(request: Request): Promise<Response> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const current = await asker(request);
    if (current instanceof Response) return current;
    const userId = new URL(request.url).searchParams.get('userId');
    if (!userId) return json({ error: 'Say whose automations.' }, 400);
    return json(await waitingAutomationsOf(current, userId));
  } catch (error) {
    return accountErrorResponse(error);
  }
}

/** `{ userId }`: the waiting automations of this person run for the asker from now on, where the asker may change them. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const current = await asker(request);
    if (current instanceof Response) return current;
    const body = await readJsonObject(request);
    if (typeof body?.userId !== 'string') return json({ error: 'Say whose automations.' }, 400);
    return json({ takenOver: await takeOverAutomationsOf(current, body.userId) });
  } catch (error) {
    return accountErrorResponse(error);
  }
}
