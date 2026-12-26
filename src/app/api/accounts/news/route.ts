import { deletionWasSeen, newsFor } from '@/backend/services/accounts/news';
import { accountRequestUser } from '@/backend/services/accounts/requestAccess';
import type { PeopleNews } from '@/shared/types/peopleNews';
import { accountErrorResponse, json, multiUserOff, readJsonObject, sameOriginChange, signInRequired } from '../_shared';

// FLUJO_INSTALLATION_WIDE_ROUTE: what waits for the signed-in person, whichever workspace they work in (#575).

export const runtime = 'nodejs';

const NOTHING: PeopleNews = { invitations: [], deletedWorkspaces: [] };

/** Who invites the signed-in person to a team, and who deleted a workspace of theirs. Nothing where nobody signs in. */
export async function GET(request: Request): Promise<Response> {
  try {
    const current = await accountRequestUser(request);
    if (!current) return json(NOTHING);
    if (!current.user) return signInRequired();
    return json(await newsFor(current.accounts, current.user));
  } catch (error) {
    return accountErrorResponse(error);
  }
}

/** The signed-in person has seen that a workspace of theirs was deleted: `{ workspace }`. */
export async function DELETE(request: Request): Promise<Response> {
  if (!sameOriginChange(request)) return json({ error: 'Forbidden' }, 403);
  try {
    const current = await accountRequestUser(request);
    if (!current) return multiUserOff();
    if (!current.user) return signInRequired();
    const body = await readJsonObject(request);
    if (typeof body?.workspace !== 'string') return json({ error: 'Say which workspace.' }, 400);
    await deletionWasSeen(current.accounts, current.user, body.workspace);
    return json({ seen: body.workspace });
  } catch (error) {
    return accountErrorResponse(error);
  }
}
