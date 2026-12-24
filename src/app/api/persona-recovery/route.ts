import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertValidWorkspaceName, InvalidWorkspaceNameError } from '@/utils/workspace';
import { PersonaRecoveryError } from '@/backend/services/enduringAgents/personaRecoveryError';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { capturePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { previewPersonaRecoveryRestore } from '@/backend/services/enduringAgents/personaRecoveryPlan';
import { restorePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryRestore';
import { isDiskFull } from '@/backend/services/backups/layout';
import { discardUpload, DiskFullError, newUploadPath, receiveUpload, uploadPath } from '@/backend/services/uploads';
import { ZipFormatError } from '@/backend/utils/zip/zipReader';
import type { PersonaRecoveryBackupSummary } from '@/shared/types/personaRecovery';
import { contentDisposition } from '@/shared/contentDisposition';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'no-store' };

async function receiveArchive(request: NextRequest, upload: string): Promise<string> {
  if (!request.body) throw new PersonaRecoveryError('Select a Persona recovery archive.');
  const size = await receiveUpload(upload, request.body, { totalBytes: Number(request.headers.get('content-length')) || 0 });
  if (!size) throw new PersonaRecoveryError('Select a non-empty Persona recovery archive.');
  const length = request.headers.get('content-length');
  if (length !== null && Number(length) !== size) throw new PersonaRecoveryError('Recovery upload was incomplete; select the original archive and retry.');
  return uploadPath(upload);
}

/** The bytes of a file that is not needed any more once they are read. */
async function* readOnce(archive: string, remove: () => Promise<void>): AsyncGenerator<Buffer> {
  try { yield* createReadStream(archive); } finally { await remove(); }
}

/**
 * POST /api/persona-recovery with the action in `x-persona-recovery-action`, for programs: `capture` answers with the
 * whole archive, `inspect` and `restore` take it as the body. People use /api/backups with the selection "agents",
 * where the work goes on by itself and can be interrupted.
 */
async function POST_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request, { strictLoopback: true });
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  if (isWorkerMode()) return NextResponse.json({ error: 'Persona recovery is unavailable on execution workers.' }, { status: 403, headers });
  const url = new URL(request.url);
  if (!url.searchParams.has('workspace') && !request.headers.has('x-flujo-workspace')) {
    return NextResponse.json({ error: 'Select an explicit workspace for Persona recovery.' }, { status: 400, headers });
  }
  const action = request.headers.get('x-persona-recovery-action');
  const upload = randomUUID();
  const discard = () => discardUpload(upload);
  let isSent = false;
  try {
    if (action === 'capture') {
      const archive = await newUploadPath(upload);
      const result = await capturePersonaRecovery(archive, { signal: request.signal });
      const summary: PersonaRecoveryBackupSummary = {
        sourceWorkspace: result.manifest.sourceWorkspace, captureId: result.manifest.captureId,
        capturedAt: result.manifest.capturedAt, counts: result.manifest.counts, archiveBytes: result.size, leftOut: result.leftOut.length,
      };
      isSent = true;
      return new NextResponse(Readable.toWeb(Readable.from(readOnce(archive, discard), { objectMode: false })) as ReadableStream<Uint8Array>, { headers: {
        ...headers, 'Content-Type': 'application/zip', 'Content-Length': String(result.size),
        'Content-Disposition': contentDisposition('attachment', `flujo-persona-recovery-${result.manifest.captureId}.zip`),
        'X-Flujo-Persona-Recovery-Summary': encodeURIComponent(JSON.stringify(summary)),
      } });
    }
    if (action !== 'inspect' && action !== 'restore') {
      return NextResponse.json({ error: 'Choose capture, inspect or restore.' }, { status: 400, headers });
    }
    const destination = assertValidWorkspaceName(url.searchParams.get('destination'));
    const archive = await receiveArchive(request, upload);
    if (action === 'inspect') return NextResponse.json(await previewPersonaRecoveryRestore(archive, destination, { signal: request.signal }), { headers });
    const previewToken = request.headers.get('x-persona-recovery-preview') ?? '';
    return NextResponse.json(await restorePersonaRecovery(archive, destination, previewToken, { signal: request.signal, giveArchive: true }), { headers });
  } catch (error) {
    if (error instanceof DiskFullError || isDiskFull(error)) return NextResponse.json({ error: 'There is not enough free space on the disk.' }, { status: 507, headers });
    const expected = [PersonaRecoveryError, ZodError, InvalidWorkspaceNameError, ZipFormatError].some(kind => error instanceof kind);
    const message = error instanceof ZodError ? 'The recovery archive contains invalid or unsupported records.'
      : expected ? (error as Error).message : 'Persona recovery could not finish. Retry when the workspace is idle and storage is available.';
    return NextResponse.json({ error: message }, { status: expected ? (action === 'capture' ? 409 : 400) : 500, headers });
  } finally { if (!isSent) await discard(); }
}

export const POST = withWorkspaceRoute(POST_handler);
