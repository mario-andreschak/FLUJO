import { NextResponse } from 'next/server';
import { snapshotStore } from '@/backend/services/snapshot/SnapshotStore';
import { isSnapshotRetentionPolicy, type SnapshotRetentionPolicy } from '@/shared/types/snapshot';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

/** `?saved` answers at once with the policy somebody saved, without counting what is stored. */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  if (new URL(request.url).searchParams.has('saved')) {
    return NextResponse.json({ policy: await snapshotStore.savedPolicy() ?? null });
  }
  return NextResponse.json(await snapshotStore.status());
}

async function PATCH_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: unknown = jsonBody.value;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid snapshot policy request' }, { status: 400 });
  }
  const fields = body as Record<string, unknown>;
  if (fields.automatic === true) {
    await snapshotStore.forgetSavedPolicy();
    return NextResponse.json({ policy: await snapshotStore.policy() });
  }
  const current = await snapshotStore.policy();
  const policy: SnapshotRetentionPolicy = {
    version: fields.version === undefined ? current.version : fields.version as SnapshotRetentionPolicy['version'],
    enabled: fields.enabled === undefined ? current.enabled : fields.enabled as boolean,
    maxBytes: fields.maxBytes === undefined ? current.maxBytes : fields.maxBytes as number,
    maxAgeMs: fields.maxAgeMs === undefined ? current.maxAgeMs : fields.maxAgeMs as number,
    maxCapturesPerRoot: fields.maxCapturesPerRoot === undefined
      ? current.maxCapturesPerRoot
      : fields.maxCapturesPerRoot as number,
    automaticCleanup: fields.automaticCleanup === undefined
      ? current.automaticCleanup
      : fields.automaticCleanup as boolean,
  };
  if (!isSnapshotRetentionPolicy(policy)) {
    return NextResponse.json({ error: 'Invalid snapshot retention policy' }, { status: 400 });
  }
  // Changing policy is intentionally non-destructive. Cleanup is always explicit.
  return NextResponse.json({ policy: await snapshotStore.updatePolicy(policy) });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
