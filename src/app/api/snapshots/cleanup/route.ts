import { NextResponse } from 'next/server';
import { askEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

/** Deletes every earlier state of a file. FLUJO cannot bring files back to before this. */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { action, confirmation } = body.value as { action?: unknown; confirmation?: unknown };
  if (action !== 'delete-all' || confirmation !== 'DELETE SNAPSHOTS') {
    return NextResponse.json({ error: 'action: "delete-all" with confirmation: "DELETE SNAPSHOTS" is expected' }, { status: 400 });
  }
  const { size } = await askEarlierFiles('forgetAll', {});
  return NextResponse.json({ reclaimedBytes: size });
}

export const POST = withWorkspaceRoute(POST_handler);
