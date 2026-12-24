import { NextRequest, NextResponse } from 'next/server';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** What agents remember is private: a backup of them is made, read and restored only on the computer FLUJO runs on. */
export function agentsBackupRefused(request: NextRequest): NextResponse | null {
  if (isWorkerMode()) return NextResponse.json({ error: 'Persona recovery is unavailable on execution workers.' }, { status: 403 });
  return assertLocalRequest(request, { strictLoopback: true });
}
