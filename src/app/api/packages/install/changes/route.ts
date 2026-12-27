import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { takePackageChange } from '@/backend/services/packages/takePackageChange';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal, refusalOf } from '@/shared/refusal';

const TakeChange = z.object({
  packageName: z.string().min(1),
  type: z.enum(['server', 'model', 'plannedExecution']),
  id: z.string().min(1),
  whose: z.enum(['package', 'mine']),
});

/**
 * POST /api/packages/install/changes: an update keeps what the person changed. This takes
 * the settings of the package instead (`whose: 'package'`), or gives the person's back.
 */
async function POST_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const wanted = TakeChange.safeParse(body.value);
  if (!wanted.success) return NextResponse.json({ error: 'packageName, type, id and whose are required' }, { status: 400 });

  const { packageName, whose, ...part } = wanted.data;
  const result = await takePackageChange(packageName, part, whose);
  if (!result.found) return NextResponse.json(refusal('package-gone', 'This part of the package is not there any more.'), { status: 404 });
  return result.error ? NextResponse.json(refusalOf(result), { status: 409 }) : NextResponse.json({ ok: true, needsKey: result.keyNeeded !== undefined });
}

export const POST = withWorkspaceRoute(POST_handler);
