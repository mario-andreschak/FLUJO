import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { v5 as uuidv5 } from 'uuid';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { BackupFileError, RESTORE_SELECTIONS } from '@/backend/services/backups/layout';
import { isDiskFull } from '@/utils/transientFileRetry';
import { readBackup } from '@/backend/services/backups/readBackup';
import { uploadPath } from '@/backend/services/uploads';
import { blobZipInput } from '@/backend/utils/zip/zipReader';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/restore/route');
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

/**
 * POST /api/restore: restores a ZIP file sent with the request into the selected workspace. For
 * programs; `POST /api/backups` takes a file of any size, works in the background and can be continued.
 */
async function POST_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  try {
    const form = await request.formData();
    const file = form.get('file');
    const chosen = form.get('selections');
    if (!file || typeof file === 'string' || typeof chosen !== 'string' || !chosen) return refuse('Missing file or selections');
    let wanted: unknown;
    try { wanted = JSON.parse(chosen); } catch { /* answered below */ }
    const selections = Array.isArray(wanted) ? RESTORE_SELECTIONS.filter(selection => wanted.includes(selection)) : [];
    if (selections.length === 0) return refuse('Invalid selections');

    const runId = randomUUID();
    const answer = await readBackup({
      input: blobZipInput(file), selections, unpackTo: uploadPath(runId), signal: request.signal,
      newId: conversationId => uuidv5(conversationId, runId),
    });
    const status = answer.status === 'failed' ? (answer.code ? 403 : 500) : answer.status === 'empty' ? 400 : 200;
    return NextResponse.json(answer, { status });
  } catch (error) {
    if (error instanceof BackupFileError) return refuse(error.message);
    if (isDiskFull(error)) return refuse('There is not enough free space on the disk. What was restored so far stays.', 507);
    log.error('A backup could not be restored', { error });
    return refuse('Failed to restore from backup', 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
