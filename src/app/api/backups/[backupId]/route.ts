import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deleteBackup, isBackupId, isBackupOfAgents, retryBackup, undoBackup } from '@/backend/services/backups';
import { agentsBackupRefused } from '@/backend/services/backups/agentsAccess';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusal } from '@/shared/refusal';

type Params = { params: Promise<{ backupId: string }> };

/**
 * POST /api/backups/{backupId}: tries what did not work once more. The body { confirmed: true } agrees to what the
 * preview shows. { undo: true } puts what a restore changed back as it was; its `undoUntil` says how long that works.
 */
async function POST_handler(request: NextRequest, { params }: Params) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const { backupId } = await params;
  const refusedForAgents = await isBackupOfAgents(backupId) && agentsBackupRefused(request);
  if (refusedForAgents) return refusedForAgents;
  const { confirmed, undo } = await readJsonBodyOr(request, {}) ?? {};
  const backup = await (undo === true ? undoBackup(backupId) : retryBackup(backupId, confirmed === true));
  if (!backup) return NextResponse.json(refusal('backup-gone', 'This backup is not there any more.'), { status: 404 });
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
