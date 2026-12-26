import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { listBackups, startBackup, type BackupSource } from '@/backend/services/backups';
import { RESTORE_SELECTIONS } from '@/backend/services/backups/layout';
import { isDiskFull } from '@/utils/transientFileRetry';
import { isUploadId, uploadedFile } from '@/backend/services/uploads';
import { ORDINARY_BACKUP_SELECTIONS } from '@/backend/services/workspace/backupExport';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { isValidWorkspaceName } from '@/utils/workspace';
import { AGENTS_SELECTION } from '@/shared/types/backup';
import { agentsBackupRefused } from '@/backend/services/backups/agentsAccess';
import { refusal } from '@/shared/refusal';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/** GET /api/backups: the backups and restores of this workspace, the newest first, with how far each of them is. */
async function GET_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request) ?? await workspaceAdminStepRefused();
  if (refused) return refused;
  return NextResponse.json({ backups: await listBackups() }, { headers: NO_STORE });
}

async function sourceOf(from: unknown): Promise<BackupSource | undefined> {
  const { uploadId, fileName, backupId } = (from ?? {}) as Record<string, unknown>;
  if (isUploadId(uploadId) && await uploadedFile(uploadId)) return { uploadId, fileName: typeof fileName === 'string' ? fileName : '' };
  const backup = (await listBackups()).find(({ id, kind, state }) => id === backupId && kind === 'backup' && state === 'finished');
  return backup && { backupId: backup.id };
}

/**
 * POST /api/backups
 * Body: { selections } makes a backup. { selections, from: { uploadId, fileName } | { backupId } } restores one.
 * With `look: true` a restore waits in the state "review" and tells in `preview` what is in the file and what it
 * replaces, until POST /api/backups/{backupId}.
 * The selection "agents", the agents with memory, stands alone. To restore them, `destination` names a workspace,
 * a new one or one that gets what it misses; the job then waits in the state "review" for POST /api/backups/{backupId}.
 * Answers at once with 202; the work goes on by itself, also after a restart.
 */
async function POST_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { selections: wanted, from, destination, look } = body.value;
  const isOfAgents = Array.isArray(wanted) && wanted.includes(AGENTS_SELECTION);
  if (isOfAgents) {
    const refusedForAgents = agentsBackupRefused(request);
    if (refusedForAgents) return refusedForAgents;
    if (from && !isValidWorkspaceName(destination)) return NextResponse.json({ error: 'Choose a workspace.' }, { status: 400, headers: NO_STORE });
  }
  const known: readonly string[] = isOfAgents ? [AGENTS_SELECTION] : from ? RESTORE_SELECTIONS : ORDINARY_BACKUP_SELECTIONS;
  const selections = Array.isArray(wanted) ? known.filter(selection => wanted.includes(selection)) : [];
  if (selections.length === 0) return NextResponse.json(refusal('choose-something', 'Choose at least one thing.'), { status: 400, headers: NO_STORE });
  const source = from ? await sourceOf(from) : undefined;
  if (from && !source) return NextResponse.json(refusal('backup-gone', 'This backup is not there any more.'), { status: 404, headers: NO_STORE });
  try {
    return NextResponse.json({ backup: await startBackup(selections, source, { destination, isLookedAt: look === true }) }, { status: 202, headers: NO_STORE });
  } catch (error) {
    if (!isDiskFull(error)) throw error;
    return NextResponse.json({ error: 'There is not enough free space on the disk.' }, { status: 507, headers: NO_STORE });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
