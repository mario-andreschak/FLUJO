import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

describe('plannedExecutionsService.runNow (#1553)', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('marks a refusal because a "Run now" is still going', async () => {
    global.fetch = jest.fn(async () => answer(409, { error: 'already running', code: 'ALREADY_RUNNING' })) as unknown as typeof fetch;
    await expect(plannedExecutionsService.runNow('morning')).resolves.toEqual({
      success: false, error: 'already running', alreadyRunning: true,
    });
  });

  it('passes on the error of a run that did not start', async () => {
    global.fetch = jest.fn(async () => answer(400, { error: 'A retired Persona planned execution cannot be run' })) as unknown as typeof fetch;
    await expect(plannedExecutionsService.runNow('morning')).resolves.toEqual({
      success: false, error: 'A retired Persona planned execution cannot be run',
    });
  });

  it('says contact was lost when no answer came back', async () => {
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(plannedExecutionsService.runNow('morning')).resolves.toEqual({
      success: false, error: 'Failed to fetch', lostContact: true,
    });
  });
});
