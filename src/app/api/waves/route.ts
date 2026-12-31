import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { listPersonas } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { startBackendInBackground } from '@/backend/init';
import { resolveWaves, WaveResolverExecutionEntry } from '@/backend/services/waves/waveResolver';
import { plannedNextRun } from '@/backend/services/scheduler/triggers/schedule';
import { assertLocalRequest } from '@/utils/http/localRequest';

const log = createLogger('app/api/waves/route');

/**
 * GET /api/waves
 * Read-only, deterministic resolution of Planned Executions into Wave chains
 * for the /waves visualization. Never arms, fires or persists anything.
 * Personas appear for the person this FLUJO belongs to.
 * Response: WavesResponse { paused, generatedAt, waves, orphans }.
 */
async function GET_handler(request: Request) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const scheduler = getSchedulerService();
    const entries = await scheduler.list();
    const personaControlAllowed = assertLocalRequest(request, { strictLoopback: true }) === null;
    const listEntries = personaControlAllowed ? entries : entries.filter((entry) => !entry.execution.personaId);
    // The start arms triggers, so a public-mode read must not use it to wake Persona work.
    if (listEntries.length === entries.length) startBackendInBackground();

    const [paused, flows, personas] = await Promise.all([
      scheduler.isPaused(),
      flowService.loadFlows(),
      personaControlAllowed ? listPersonas().catch(() => []) : Promise.resolve([]),
    ]);
    const personaNames = new Map(personas.map(({ id, name }) => [id, name]));

    // Map scheduler entries to the resolver's minimal shape, backfilling a
    // next-run for predictable triggers whose live status lacks one (e.g. when
    // paused/disabled, nothing is armed so status.nextRun is absent). This is a
    // read-only computation via croner — it schedules nothing.
    const executions: WaveResolverExecutionEntry[] = listEntries.map((entry) => {
      let nextRun = entry.status?.nextRun ?? null;
      if (!nextRun) {
        nextRun = plannedNextRun(entry.execution.trigger);
      }
      return { execution: entry.execution, status: { nextRun } };
    });

    const response = resolveWaves({ executions, flows, personaNames, paused });
    return json(response, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
