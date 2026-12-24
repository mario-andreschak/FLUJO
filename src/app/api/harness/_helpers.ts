import { z } from 'zod';
import { HarnessError } from '@/backend/services/harness/errors';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/harness');

export async function harnessBody(request: Request): Promise<unknown> {
  try { return await request.json(); }
  catch { throw new HarnessError('Send the request as JSON.'); }
}

export function harnessErrorResponse(error: unknown) {
  if (error instanceof HarnessError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
  if (error instanceof z.ZodError) return Response.json({ error: error.issues.map(issue => issue.message).join(' ') }, { status: 400 });
  log.error('A request about improving agents failed', error);
  return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
}
