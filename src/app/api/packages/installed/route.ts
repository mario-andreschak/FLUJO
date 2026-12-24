import { withWorkspaceRoute } from '@/app/api/_workspace';
/**
 * GET /api/packages/installed (issue #211).
 *
 * Lists every package recorded in the install ledger (name, version, installed
 * date, entity counts). `?updates=1` also asks the registry for newer versions,
 * which takes longer, so the list shows first without it.
 *
 * Local-only, fail-closed (same posture as the install / uninstall routes).
 */
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { listInstalledPackages, listInstalledPackagesWithUpdates } from '@/backend/services/packages/installPackage';

async function GET_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const packages = await (new URL(request.url).searchParams.has('updates') ? listInstalledPackagesWithUpdates() : listInstalledPackages());
  return NextResponse.json({ packages }, { status: 200 });
}

export const GET = withWorkspaceRoute(GET_handler);
