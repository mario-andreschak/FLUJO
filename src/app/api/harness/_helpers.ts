import { z } from 'zod';
import { HarnessError } from '@/backend/services/harness/errors';
import { createLogger } from '@/utils/logger';
import { INVALID_JSON_OBJECT_BODY_MESSAGE, readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/harness');

export async function harnessBody(request: Request): Promise<unknown> {
  const body = await readJsonBody(request);
  if (!body.ok) throw new HarnessError(INVALID_JSON_OBJECT_BODY_MESSAGE);
  return body.value;
}

export function harnessErrorResponse(error: unknown) {
  if (error instanceof HarnessError) return Response.json(refusalOf(error), { status: error.status });
  if (error instanceof z.ZodError) return Response.json({ error: error.issues.map(issue => issue.message).join(' ') }, { status: 400 });
  log.error('A request about improving agents failed', error);
  return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
}
