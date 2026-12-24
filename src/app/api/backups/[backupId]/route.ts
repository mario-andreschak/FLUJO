import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deleteBackup, isBackupId, retryBackup } from '@/backend/services/backups';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

type Params = { params: Promise<{ backupId: string }> };

/** POST /api/backups/{backupId}: tries what did not work once more. */
async function POST_handler(request: NextRequest, { params }: Params) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const backup = await retryBackup((await params).backupId);
  if (!backup) return NextResponse.json({ error: 'This backup is not there any more.' }, { status: 404 });
  return NextResponse.json({ backup }, { status: 202 });
}

/** DELETE /api/backups/{backupId}: stops it when it is at work, and removes it with its file. */
async function DELETE_handler(request: NextRequest, { params }: Params) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const { backupId } = await params;
  if (isBackupId(backupId)) await deleteBackup(backupId);
  return new NextResponse(null, { status: 204 });
}

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
