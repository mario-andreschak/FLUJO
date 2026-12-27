import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { reasonText } from '@/frontend/utils/request';

jest.mock('../../helpers/allWords', () => jest.requireActual('@/frontend/i18n/messages'));
jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const previousFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => {
  fetchMock = jest.fn();
  global.fetch = fetchMock;
});
afterEach(() => {
  global.fetch = previousFetch;
});

describe('saving a model', () => {
  // The model service only runs in a browser; a bare window is enough for the refused saves below.
  const globals = globalThis as { window?: unknown };
  beforeAll(() => { globals.window = {}; });
  afterAll(() => { delete globals.window; });

  it('keeps other failures as plain errors', async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: 'Provider is required' }));
    const result = await modelService.updateModel({ id: 'm1', name: 'gpt', ApiKey: '' });
    expect(result).toEqual({ success: false, error: reasonText('', 'Provider is required') });
  });
});

describe('saving an app', () => {
  it('reports a save the server refused, also when the form carries the on/off switch', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { error: 'Ask an admin.', code: 'HOST_ACCESS_REQUIRED' }));
    expect(await mcpService.updateServerConfig('files', { command: 'sh', disabled: false }))
      .toMatchObject({ success: false, error: expect.stringContaining('An admin can allow it.'), isRefused: true, hostAccessRequired: true });
  });

  it.each([400, 503])('loses no switch FLUJO did not save: %s', async status => {
    fetchMock.mockResolvedValueOnce(jsonResponse(status, { error: 'Not now.' }));
    expect(await mcpService.updateServerConfig('files', { disabled: false })).toMatchObject({ success: false, isRefused: status === 400 });
  });

  it('knows when the app was deleted meanwhile', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: 'Server files not found' }));
    expect(await mcpService.updateServerConfig('files', { favorite: true })).toMatchObject({ success: false, isGone: true });
  });

  it.each([true, false])('counts a switch as saved when it was, although connecting failed: %s', async wasSaved => {
    const saved = { name: 'files', disabled: !wasSaved };
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: 'connect failed' })).mockResolvedValueOnce(jsonResponse(200, [saved]));
    expect(await mcpService.updateServerConfig('files', { disabled: false }))
      .toMatchObject(wasSaved ? { success: true, data: saved } : { success: false, isRefused: false, error: reasonText('', 'connect failed') });
  });
});
