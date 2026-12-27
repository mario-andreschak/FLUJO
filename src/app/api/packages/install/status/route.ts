import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { getLastInstallSummary } from '@/backend/services/packages/installPackage';
import { refusal } from '@/shared/refusal';

/**
 * The last install summary of one package, from the record of installed packages.
 *
 * @deprecated The answer of `POST /api/packages/install` is that summary, and `GET /api/packages/installed` lists what is installed.
 */
async function GET_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const packageName = new URL(request.url).searchParams.get('package');
  if (!packageName) {
    return NextResponse.json({ error: 'The "package" query parameter is required' }, { status: 400 });
  }

  const summary = await getLastInstallSummary(packageName);
  if (!summary) {
    return NextResponse.json(refusal('package-gone', `No install record for package "${packageName}"`), { status: 404 });
  }

  return NextResponse.json({ package: packageName, summary }, { status: 200 });
}

export const GET = withWorkspaceRoute(GET_handler);
