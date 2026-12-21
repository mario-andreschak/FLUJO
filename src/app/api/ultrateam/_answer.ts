import { NextResponse } from 'next/server';
import { UltrateamActionError } from '@/backend/services/ultrateam';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/ultrateam');

/** A refused team change answers with its own words and status; anything else is logged and named. */
export function answerUltrateamError(error: unknown, doing: string): NextResponse {
  if (error instanceof UltrateamActionError) return NextResponse.json({ error: error.message }, { status: error.status });
  log.error(`Ultrateam: ${doing} failed`, { error });
  return NextResponse.json({ error: `${doing} failed: ${error instanceof Error ? error.message : String(error)}` }, { status: 500 });
}
