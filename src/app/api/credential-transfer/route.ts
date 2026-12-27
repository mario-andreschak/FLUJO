import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readBoundedBody } from '@/utils/http/boundedBody';
import { exportCredentialTransfer } from '@/backend/services/workspace/credentialTransfer';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { contentDisposition } from '@/shared/contentDisposition';
import { refusal } from '@/shared/refusal';
import { RecipientTransferError } from '@/utils/encryption/recipientTransfer';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/credential-transfer/route');

async function POST_handler(request: NextRequest) {
  const local = assertLocalRequest(request, { strictLoopback: true });
  if (local) return local;
  if (isWorkerMode()) return NextResponse.json(refusal('worker-mode', 'Transfer unavailable in worker mode.'), { status: 403 });
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const body = await readBoundedBody(request, 4096);
    let passphrase: string;
    try {
      const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      if (input.confirmCredentialTransfer !== true || typeof input.recipientPassphrase !== 'string') throw new RecipientTransferError();
      passphrase = input.recipientPassphrase;
    } finally { body.fill(0); }
    const envelope = await exportCredentialTransfer(passphrase);
    return new NextResponse(new Uint8Array(envelope), { headers: {
      'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
      'Content-Disposition': contentDisposition('attachment', 'flujo-credentials.flujo-transfer'),
    } });
  } catch (error) {
    if (!(error instanceof RecipientTransferError)) log.error('Could not save a credential transfer', error);
    return NextResponse.json({
      error: 'Credential transfer failed. Check the passphrase and source credential integrity.',
      ...(error instanceof RecipientTransferError ? { code: error.problem } : {}),
    }, { status: 400 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
