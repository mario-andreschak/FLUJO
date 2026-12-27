/** @jest-environment node */
import { NextRequest } from 'next/server';
import { RefusedError, refusal, refusalOf } from '@/shared/refusal';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/utils/http/localRequest', () => ({ ...jest.requireActual('@/utils/http/localRequest'), assertLocalRequest: () => null }));
jest.mock('@/backend/init', () => ({ ensureBackendInitialized: async () => undefined }));
const scheduler = { get: jest.fn(async (): Promise<unknown> => null), queueRunNow: jest.fn(), runNow: jest.fn() };
jest.mock('@/backend/services/scheduler', () => ({ getSchedulerService: () => scheduler }));
const forceReconnect = jest.fn();
jest.mock('@/backend/services/mcp', () => ({ mcpService: { forceReconnect: () => forceReconnect() } }));

import { POST as restart } from '@/app/api/mcp/servers/[name]/restart/route';
import { brokeOff } from '@/app/api/_brokeOff';
import { POST as run } from '@/app/api/planned-executions/[id]/run/route';

const post = (body?: unknown) => new NextRequest('http://localhost/api', { method: 'POST', ...(body !== undefined && { body: JSON.stringify(body) }) });

describe('a refusal reaches the page with its code, so the page can say why', () => {
  it.each([[{ wait: false }, scheduler.queueRunNow], [{ wait: true }, scheduler.runNow]])('for an automation that cannot start: %j', async (body, start) => {
    start.mockResolvedValue(refusal('automation-gone', 'There is no such automation'));
    const response = await run(post(body), { params: Promise.resolve({ id: 'a1' }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'There is no such automation', code: 'automation-gone' });
  });

  it('for an app that is turned off', async () => {
    forceReconnect.mockResolvedValue({ success: false, ...refusal('app-off', 'The app is off', { name: 'Mail' }) });
    const response = await restart(post(), { params: Promise.resolve({ name: 'mail' }) });
    expect(await response.json()).toEqual({ success: false, error: 'The app is off', code: 'app-off', values: { name: 'Mail' } });
  });

  it('for a full disk, whatever broke off', async () => {
    const response = brokeOff(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }), 'Internal server error');
    expect(response.status).toBe(507);
    expect(await response.json()).toMatchObject({ code: 'disk-full' });
  });

  it.each([[undefined], [null], ['at read (/home/somebody/secret.ts:1:1)'], [7]])('and what is neither an error nor a result is not told: %j', (thrown) => {
    expect(refusalOf(thrown, 'Failed to load')).toEqual({ error: 'Failed to load' });
  });

  it('but tells nothing of an error FLUJO has no sentence for', async () => {
    const response = brokeOff(new Error('secret path'), 'Internal server error');
    expect([response.status, await response.json()]).toEqual([500, { error: 'Internal server error' }]);
    const refused = brokeOff(new RefusedError('It is busy', 409, 'app-off', { name: 'Mail' }), 'Internal server error');
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'It is busy', code: 'app-off', values: { name: 'Mail' } }]);
  });
});
