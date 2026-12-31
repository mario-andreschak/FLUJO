import { promises as fs } from 'node:fs';
import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { restoreCredentialTransfer } from '@/backend/services/workspace/credentialTransfer';
import { discardUpload, isUploadId, uploadPath } from '@/backend/services/uploads';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { refusal } from '@/shared/refusal';
import { recordWorkspaceCreated } from '@/backend/services/accounts/admin';
import { currentSharedEditor } from '@/backend/services/sharedItems/guard';
import { RecipientTransferError } from '@/utils/encryption/recipientTransfer';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/credential-transfer/restore/route');

async function takeUpload(id: string): Promise<Buffer> {
  try { return await fs.readFile(uploadPath(id)); } finally { await discardUpload(id); }
}

/** The transfer comes as `file`, or in parts through /api/uploads and is then named by `uploadId`. */
async function POST_handler(request: NextRequest) {
  const local = assertLocalRequest(request, { strictLoopback: true });
  if (local) return local;
  if (isWorkerMode()) return NextResponse.json(refusal('worker-mode', 'Transfer unavailable in worker mode.'), { status: 403 });
  // Owner admission is separate from unlocking an existing workspace. Restore
  // creates an unused namespace with its own explicitly supplied private key.
  try {
    const form = await request.formData();
    const file = form.get('file');
    const uploadId = form.get('uploadId');
    const transferPassphrase = form.get('recipientPassphrase');
    const localPassphrase = form.get('localPassphrase');
    const workspace = form.get('workspace');
    if (!(file instanceof File) && !isUploadId(uploadId) || typeof transferPassphrase !== 'string' || typeof localPassphrase !== 'string'
        || typeof workspace !== 'string' || form.get('confirmCredentialTransfer') !== 'true') throw new RecipientTransferError();
    const envelope = file instanceof File ? Buffer.from(await file.arrayBuffer()) : await takeUpload(String(uploadId));
    try {
      const owner = (await currentSharedEditor())?.user.id ?? null;
      const { workspace: restored, leftOutApps } = await restoreCredentialTransfer(envelope, transferPassphrase, workspace, localPassphrase, {
        signal: request.signal, beforePublish: (name) => recordWorkspaceCreated(name, owner),
      });
      return NextResponse.json({ success: true, workspace: restored, leftOutApps, encryptionProtection: 'passphrase' }, { headers: { 'Cache-Control': 'no-store' } });
    } finally { envelope.fill(0); }
  } catch (error) {
    if (!(error instanceof RecipientTransferError)) log.error('Could not open a credential transfer', error);
    return NextResponse.json({
      error: 'Credential restore failed. Check the transfer, passphrases, expiry and unused workspace name.',
      ...(error instanceof RecipientTransferError ? { code: error.problem } : {}),
    }, { status: 400 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
