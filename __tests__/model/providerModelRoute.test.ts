jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: (handler: unknown) => handler,
}));

jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(),
}));

jest.mock('@/app/api/model/backend-provider-adapter', () => ({
  fetchProviderModels: jest.fn(),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: jest.fn(),
    verbose: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import { POST } from '@/app/api/model/provider/route';
import { AntigravitySignInError } from '@/backend/services/model/adapters/antigravitySignIn';
import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';

const mockAssertUnlocked =
  (jest.requireMock('@/utils/encryption/lockGate') as { assertUnlocked: jest.Mock })
    .assertUnlocked;
const mockFetchProviderModels =
  (jest.requireMock('@/app/api/model/backend-provider-adapter') as {
    fetchProviderModels: jest.Mock;
  }).fetchProviderModels;

const invoke = (body: unknown): Promise<Response> =>
  (POST as unknown as (request: { json: () => Promise<unknown> }) => Promise<Response>)({
    json: async () => body,
  });

describe('provider model discovery route', () => {
  it('admits Codex subscription discovery without a provider URL', async () => {
    const response = await invoke({ baseUrl: '', profileId: 'codex' });
    expect(response.status).toBe(200);
    expect(mockFetchProviderModels).toHaveBeenCalledWith('', undefined, undefined, undefined, 'codex', false);
  });

  it('passes on that the person chose the workspace variable for this address', async () => {
    const response = await invoke({ baseUrl: 'https://other.example/v1', apiKey: '${global:OPENAI}', keyChosenHere: true });
    expect(response.status).toBe(200);
    expect(mockFetchProviderModels).toHaveBeenCalledWith('https://other.example/v1', undefined, undefined, '${global:OPENAI}', undefined, true);
  });

  beforeEach(() => {
    mockAssertUnlocked.mockReset().mockResolvedValue(null);
    mockFetchProviderModels.mockReset().mockResolvedValue([]);
  });

  it('accepts validated native Gemini discovery without a base URL', async () => {
    const response = await invoke({
      baseUrl: '',
      modelId: 'draft-id',
      apiKey: 'secret',
      profileId: 'gemini-native',
    });

    expect(response.status).toBe(200);
    expect(mockFetchProviderModels).toHaveBeenCalledWith(
      '',
      'draft-id',
      undefined,
      'secret',
      'gemini-native',
      false,
    );
  });

  it('rejects an arbitrary discovery profile', async () => {
    const response = await invoke({
      baseUrl: '',
      profileId: 'user-supplied-native-provider',
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Unsupported provider discovery profile',
    });
    expect(mockFetchProviderModels).not.toHaveBeenCalled();
  });

  it('continues requiring a base URL for URL-based discovery', async () => {
    const response = await invoke({ profileId: 'openai' });

    expect(response.status).toBe(400);
    expect(mockFetchProviderModels).not.toHaveBeenCalled();
  });

  it('bounds provider search input before calling the backend', async () => {
    const response = await invoke({
      baseUrl: 'https://api.openai.com/v1',
      profileId: 'openai',
      searchTerm: 'x'.repeat(201),
    });

    expect(response.status).toBe(400);
    expect(mockFetchProviderModels).not.toHaveBeenCalled();
  });

  it('answers with FLUJO\'s reason when it may not use the computer\'s Antigravity sign-in (#1478)', async () => {
    mockFetchProviderModels.mockRejectedValue(new AntigravitySignInError('antigravity_sign_in_suspended', 'Google has suspended Antigravity.'));
    const response = await invoke({ baseUrl: '', profileId: 'antigravity-cli' });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Google has suspended Antigravity.', code: 'antigravity_sign_in_suspended' });
  });

  it.each([
    ['sign_in_required', 401],
    ['agy_outdated', 503],
    ['api_key_rejected', 502],
  ] as const)('passes the Antigravity problem %s on with its code, so AI models can offer sign-in (#1478)', async (code, status) => {
    const problem = antigravityProblem(code);
    mockFetchProviderModels.mockRejectedValue(problem);
    const response = await invoke({ baseUrl: '', profileId: 'antigravity-cli' });

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ error: problem.message, code });
  });
});
