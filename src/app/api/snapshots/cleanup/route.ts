import { NextResponse } from 'next/server';
import { SnapshotStoreBusyError, snapshotStore } from '@/backend/services/snapshot/SnapshotStore';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: { action?: unknown; confirmation?: unknown } = jsonBody.value;

  try {
    if (body.action === 'clean-old') {
      const result = await snapshotStore.cleanup(true);
      return NextResponse.json({ ...result, status: await snapshotStore.status() });
    }
    if (body.action === 'delete-all') {
      if (body.confirmation !== 'DELETE SNAPSHOTS') {
        return NextResponse.json(
          { error: 'Type DELETE SNAPSHOTS to delete snapshot history' },
          { status: 400 },
        );
      }
      const result = await snapshotStore.deleteAll();
      return NextResponse.json({ ...result, status: await snapshotStore.status() });
    }
    return NextResponse.json({ error: 'Unknown cleanup action' }, { status: 400 });
  } catch (error: unknown) {
    if (error instanceof SnapshotStoreBusyError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return NextResponse.json({ error: 'Unable to clean snapshot history' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
