import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { validateSchedule, scheduleNextRuns } from '@/backend/services/scheduler/triggers/schedule';
import { isEveryWeeks } from '@/backend/services/scheduler/startCheck';
import { json } from '../_helpers';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/planned-executions/preview-schedule/route');

/**
 * POST /api/planned-executions/preview-schedule
 * Validate a cron pattern and preview upcoming fire times, for the editor UI.
 * Body: { cron: string, timezone?: string, everyWeeks?: { count: number, from: string } }
 * Response: { valid: boolean, error?: string, nextRuns: string[] }
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value;
    const cron = typeof body?.cron === 'string' ? body.cron : '';
    const timezone = typeof body?.timezone === 'string' && body.timezone ? body.timezone : undefined;
    const everyWeeks = isEveryWeeks(body?.everyWeeks) ? body.everyWeeks : undefined;
    if (!cron.trim()) {
      return json({ valid: false, error: 'A cron pattern is required', nextRuns: [] }, 200);
    }
    const result = validateSchedule(cron, timezone);
    if (!result.valid) {
      return json({ valid: false, ...refusalOf(result), nextRuns: [] }, 200);
    }
    return json({ valid: true, nextRuns: scheduleNextRuns({ cron, timezone, everyWeeks }, 3) }, 200);
  } catch (error) {
    log.error('Error handling POST request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
