import { NextResponse } from 'next/server';
import { chooseExposure, chooseExposureNow, networkExposure } from '@/backend/services/security/networkExposure';
import { isSignInSetUp } from '@/backend/services/security/ownerStartup';
import { isExposureMode } from '@/utils/http/exposureMode';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';

// FLUJO_INSTALLATION_WIDE_ROUTE: configures the single process-wide listener.

const view = async () => NextResponse.json(await networkExposure(), { headers: { 'Cache-Control': 'no-store' } });

/** Who can open this FLUJO now, and what was chosen for the next start. */
export async function GET() {
  return runWithWorkspace(DEFAULT_WORKSPACE, async () => await assertUnlocked() ?? view());
}

/**
 * Saves a choice for the next start; with `startAgain` FLUJO makes that start itself where it can. Other computers are let in
 * only once people have to sign in.
 */
export async function PATCH(request: Request) {
  return runWithWorkspace(DEFAULT_WORKSPACE, async () => {
    const locked = await assertUnlocked();
    if (locked) return locked;
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const { chosen, acceptsAllPages, startAgain } = (body.value ?? {}) as Record<string, unknown>;
    if ((chosen !== undefined && !isExposureMode(chosen)) || (acceptsAllPages !== undefined && typeof acceptsAllPages !== 'boolean')) {
      return NextResponse.json({ error: 'chosen or acceptsAllPages is not valid.' }, { status: 400 });
    }
    if (chosen !== undefined && chosen !== 'localhost' && !await isSignInSetUp()) {
      return NextResponse.json({ error: 'Turn on sign-in first, under Settings > People.', code: 'SIGN_IN_NOT_SET_UP' }, { status: 409 });
    }
    if (chosen !== undefined && startAgain === true) await chooseExposureNow(chosen);
    else await chooseExposure({ chosen, acceptsAllPages });
    return view();
  });
}
