import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { uploadPath } from '@/backend/services/uploads';
import { isDiskFull } from '@/backend/services/backups/layout';
import { writeBackup } from '@/backend/services/backups/writeBackup';
import { ORDINARY_BACKUP_SELECTIONS } from '@/backend/services/workspace/backupExport';
import { openZipOutput } from '@/backend/utils/zip/zipFile';
import { ZipWriter } from '@/backend/utils/zip/zipWriter';
import { contentDisposition } from '@/shared/contentDisposition';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/backup/route');

/**
 * POST /api/backup: makes a backup and answers with the ZIP file. For programs; it holds the
 * selected workspace only. `POST /api/backups` does the same in the background and can be continued.
 */
async function POST_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { selections: wanted } = body.value;
  const selections = Array.isArray(wanted) ? ORDINARY_BACKUP_SELECTIONS.filter(selection => wanted.includes(selection)) : [];
  if (selections.length === 0) return NextResponse.json({ error: 'Invalid selections' }, { status: 400 });

  const file = uploadPath(randomUUID());
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const output = await openZipOutput(file);
    let status: string;
    try { ({ status } = await writeBackup({ zip: new ZipWriter(output), selections, signal: request.signal })); }
    finally { await output.close(); }
    const stream = createReadStream(file);
    stream.once('close', () => { void fs.rm(file, { force: true }).catch(() => undefined); });
    return new NextResponse(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(output.position),
        'X-Flujo-Backup-Status': status,
        'Cache-Control': 'no-store',
        'Content-Disposition': contentDisposition('attachment', 'flujo-backup.zip'),
      },
    });
  } catch (error) {
    await fs.rm(file, { force: true });
    if (isDiskFull(error)) return NextResponse.json({ error: 'There is not enough free space on the disk.' }, { status: 507 });
    log.error('A backup could not be made', { error });
    return NextResponse.json({ error: 'Failed to create backup' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
