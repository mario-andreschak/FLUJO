import { mcpService } from '@/frontend/services/mcp';

const answers = (isOff: boolean) => {
  global.fetch = jest.fn(async (_address: string, init?: RequestInit) => (init?.method === 'PUT'
    ? { ok: false, status: 500, json: async () => ({ error: 'It broke' }) }
    : { ok: true, status: 200, json: async () => [{ name: 'mail', disabled: isOff }] })) as unknown as typeof fetch;
};

it('counts a switch as saved when it was, although the answer was an error', async () => {
  answers(true);
  expect(await mcpService.updateServerConfig('mail', { disabled: true })).toEqual({ success: true, data: { name: 'mail', disabled: true } });
});

it('tells when a switch was not saved', async () => {
  answers(false);
  expect(await mcpService.updateServerConfig('mail', { disabled: true })).toMatchObject({ success: false, error: 'It broke', isRefused: false });
});
