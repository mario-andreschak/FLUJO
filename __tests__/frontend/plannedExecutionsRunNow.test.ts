/** @jest-environment ./jest.environment.jsdom.cjs */
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { reasonText } from '@/frontend/utils/request';

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

describe('plannedExecutionsService.runNow (#1553)', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('returns the durable start receipt without waiting for the run', async () => {
    global.fetch = jest.fn(async () => answer(202, {
      queued: true,
      runId: 'run-1',
      queuedAt: '2026-12-23T12:00:00.000Z',
    })) as unknown as typeof fetch;
    await expect(plannedExecutionsService.runNow('morning', 'run-0')).resolves.toEqual({
      success: true,
      runId: 'run-1',
      queuedAt: '2026-12-23T12:00:00.000Z',
    });
    expect(JSON.parse(jest.mocked(global.fetch).mock.calls[0][1]!.body as string))
      .toEqual({ wait: false, interruptedRunId: 'run-0' });
  });

  it('passes on the error of a run that did not start', async () => {
    global.fetch = jest.fn(async () => answer(400, { error: 'A retired Persona planned execution cannot be run' })) as unknown as typeof fetch;
    await expect(plannedExecutionsService.runNow('morning')).resolves.toEqual({
      success: false, error: reasonText('', 'A retired Persona planned execution cannot be run'),
    });
  });

  it('says contact was lost when no answer came back', async () => {
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(plannedExecutionsService.runNow('morning')).resolves.toEqual({
      success: false, error: reasonText('FLUJO does not answer right now. Try again.', 'Failed to fetch'), lostContact: true,
    });
  });
});

it('asks for the runs of an automation at its own address, also when the id in a link names another one', async () => {
  const realFetch = global.fetch;
  global.fetch = jest.fn(async () => answer(200, { runs: [], older: null })) as unknown as typeof fetch;
  try {
    await plannedExecutionsService.loadRuns('../flow/other', 7);
    expect(jest.mocked(global.fetch).mock.calls.map(([address]) => address)).toEqual(['/api/planned-executions/..%2Fflow%2Fother/runs?before=7']);
  } finally {
    global.fetch = realFetch;
  }
});
