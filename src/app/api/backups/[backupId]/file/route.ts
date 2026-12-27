import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { isBackupOfAgents, openBackupFile } from '@/backend/services/backups';
import { agentsBackupRefused } from '@/backend/services/backups/agentsAccess';
import { contentDisposition } from '@/shared/contentDisposition';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { resumableResponse, resumeAt } from '@/utils/http/fileRange';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

type Params = { params: Promise<{ backupId: string }> };

/** GET /api/backups/{backupId}/file: the backup as a ZIP file. A download that broke off goes on where it was. */
async function GET_handler(request: NextRequest, { params }: Params) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request) ?? await workspaceAdminStepRefused();
  if (refused) return refused;
  const { backupId } = await params;
  const refusedForAgents = await isBackupOfAgents(backupId) && agentsBackupRefused(request);
  if (refusedForAgents) return refusedForAgents;
  const file = await openBackupFile(backupId);
  if (!file) return NextResponse.json(refusal('backup-gone', 'This backup is not there any more.'), { status: 404 });
  const start = resumeAt(request, file);
  return resumableResponse(file.from(start), { ...file, start }, {
    'Content-Type': 'application/zip',
    'Cache-Control': 'private, no-store',
    'Content-Disposition': contentDisposition('attachment', file.fileName),
  });
}

export const GET = withWorkspaceRoute(GET_handler);
