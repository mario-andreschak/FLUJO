import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let mockRoot = '';
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockRoot }));
jest.mock('@/backend/services/accounts/hostAccess', () => ({ assertHostAccess: jest.fn(async () => {}), mayUseComputerSignIn: jest.fn(async () => true) }));
jest.mock('@/backend/services/model/adapters/antigravityAcpProfile', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityAcpProfile'),
  resolveAgyRuntime: jest.fn(), isAntigravityCliInstalled: jest.fn(() => true),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({
  listAntigravityModels: jest.fn(), antigravitySignInGeneration: jest.fn(() => 0),
}));
jest.mock('@/backend/services/model/cache', () => ({ modelCache: { get: jest.fn(), set: jest.fn(), credentialFingerprint: jest.fn((s: string) => `fingerprint:${s}`) } }));

import { fetchAntigravityCliModels, inspectAntigravityRuntime, normalizeAntigravityCatalog, _clearAntigravityCatalogsForTests } from '@/backend/services/model/adapters/antigravityCliDiscovery';
import { modelCache } from '@/backend/services/model/cache';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { resolveAgyRuntime, isAntigravityCliInstalled } from '@/backend/services/model/adapters/antigravityAcpProfile';
import { antigravitySignInGeneration, listAntigravityModels } from '@/backend/services/model/adapters/antigravityAcpPool';
import { antigravitySuspension, _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';
import sessionNew from './fixtures/agyAcp/session-new.json';
import { pausesAreOverAtOnce } from '../helpers/shortPauses';

const recorded = sessionNew.reply.result.models.availableModels.map(model => ({ id: model.modelId, name: model.name }));
const listed = (models = recorded) => ({ models, agentVersion: '1.5.22', generation: 0 });

beforeEach(async () => {
  jest.clearAllMocks();
  mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-antigravity-discovery-'));
  _clearAntigravityCatalogsForTests();
  _resetAntigravitySignInForTests();
  jest.mocked(resolveAgyRuntime).mockResolvedValue({ binary: '/agy', version: '1.5.22' });
  jest.mocked(listAntigravityModels).mockResolvedValue(listed());
  jest.mocked(antigravitySignInGeneration).mockReturnValue(0);
});
afterEach(async () => { await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

test('the list comes from agy\'s ACP model list, grouped by effort, and is cached by version, profile and sign-in, never by a token', async () => {
  const models = await fetchAntigravityCliModels('api-key');
  expect(models.find(model => model.id === 'gemini-4-neon')).toMatchObject({ name: 'Gemini 4 Neon', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] });
  const [identity] = jest.mocked(modelCache.set).mock.calls[0];
  expect(identity).toEqual({ baseUrl: '', provider: 'antigravity-cli', adapter: 'antigravity-cli',
    profileId: expect.stringMatching(/^antigravity-acp:1\.5\.22:key-[a-f0-9]{24}:0$/), credentialFingerprint: expect.stringMatching(/^fingerprint:key-/) });
  expect(JSON.stringify(identity)).not.toContain('api-key');
  expect(listAntigravityModels).toHaveBeenCalledWith(expect.objectContaining({ id: expect.stringMatching(/^key-/) }), 'api-key', { retrySignIn: false });
  expect(assertHostAccess).toHaveBeenCalledWith('command-line-model');
});

test('the account list is cached too, and a sign-in or sign-out gives it a new identity', async () => {
  await fetchAntigravityCliModels('');
  expect(jest.mocked(modelCache.set).mock.calls[0][0]).toMatchObject({ profileId: 'antigravity-acp:1.5.22:account:0', credentialFingerprint: 'fingerprint:account' });
  jest.mocked(antigravitySignInGeneration).mockReturnValue(1);
  await fetchAntigravityCliModels('');
  expect(jest.mocked(modelCache.set).mock.calls[1][0]).toMatchObject({ profileId: 'antigravity-acp:1.5.22:account:1' });
});

test('a cached list is used only for the same checked runtime', async () => {
  jest.mocked(modelCache.get).mockReturnValueOnce([{ id: 'cached', name: 'Cached' }]);
  expect(await fetchAntigravityCliModels('api-key')).toEqual([{ id: 'cached', name: 'Cached' }]);
  expect(listAntigravityModels).not.toHaveBeenCalled();
  jest.mocked(resolveAgyRuntime).mockRejectedValueOnce(antigravityProblem('agy_outdated', { version: '1.4.8' }));
  await expect(fetchAntigravityCliModels('api-key')).rejects.toThrow('Antigravity CLI 1.4.8 is too old for FLUJO. Run "agy update"');
});

test('only what the person asks for tries a missing Google sign-in again', async () => {
  await fetchAntigravityCliModels('');
  await fetchAntigravityCliModels('', { retrySignIn: true });
  expect(jest.mocked(listAntigravityModels).mock.calls.map(([, , options]) => options?.retrySignIn)).toEqual([false, true]);
});

test('a missing Google sign-in is told as sign_in_required, which the setup screens turn into "Sign in with Google"', async () => {
  jest.mocked(listAntigravityModels).mockRejectedValue(antigravityProblem('sign_in_required'));
  await expect(fetchAntigravityCliModels('')).rejects.toMatchObject({ code: 'sign_in_required', status: 401 });
});

test('a transient failure retries once, then shows the last known list for the same identity; other failures are never hidden', async () => {
  pausesAreOverAtOnce();
  await fetchAntigravityCliModels('api-key');
  jest.mocked(listAntigravityModels).mockRejectedValueOnce(antigravityProblem('agy_start_failed')).mockResolvedValueOnce(listed([{ id: 'retried', name: 'Retried' }]));
  expect(await fetchAntigravityCliModels('api-key')).toMatchObject([{ id: 'retried' }]);
  jest.mocked(listAntigravityModels).mockRejectedValue(antigravityProblem('agy_start_failed'));
  expect(await fetchAntigravityCliModels('api-key')).toMatchObject([{ id: 'retried', description: expect.stringMatching(/could not be loaded/) }]);
  await expect(fetchAntigravityCliModels('another-key')).rejects.toMatchObject({ code: 'agy_start_failed' });
  jest.mocked(listAntigravityModels).mockReset().mockRejectedValue(antigravityProblem('sign_in_required'));
  await expect(fetchAntigravityCliModels('api-key')).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(listAntigravityModels).toHaveBeenCalledTimes(1);
});

test('a stopped sign-in lists nothing and starts nothing, while an API key still lists models (#1478)', async () => {
  antigravitySuspension('PERMISSION_DENIED (code 403): reason TOS_VIOLATION', true);
  await expect(fetchAntigravityCliModels('')).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
  expect(listAntigravityModels).not.toHaveBeenCalled();
  expect(resolveAgyRuntime).not.toHaveBeenCalled();
  await expect(fetchAntigravityCliModels('api-key')).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ id: 'gemini-3.1-pro' })]));
});

test('the runtime line of Test model names the checked version, or FLUJO\'s own problem text', async () => {
  expect(await inspectAntigravityRuntime()).toEqual({ configuredVersion: '1.5.22+ (1.x)', installed: true, verified: true, actualVersion: '1.5.22' });
  for (const [problem, code, version] of [
    [antigravityProblem('agy_missing'), 'missing', null],
    [antigravityProblem('agy_outdated', { version: '1.4.8' }), 'outdated', '1.4.8'],
    [antigravityProblem('agy_unsupported_major', { version: '2.0.0' }), 'unsupported', '2.0.0'],
    [antigravityProblem('agy_incompatible'), 'incompatible', null],
  ] as const) {
    jest.mocked(resolveAgyRuntime).mockRejectedValueOnce(Object.assign(problem, version ? { version } : {}));
    expect(await inspectAntigravityRuntime()).toMatchObject({ verified: false, actualVersion: version, problem: { code, message: problem.message } });
  }
  jest.mocked(isAntigravityCliInstalled).mockReturnValue(false);
  jest.mocked(resolveAgyRuntime).mockRejectedValueOnce(new Error('private path and credential'));
  const status = await inspectAntigravityRuntime();
  expect(status).toEqual({ configuredVersion: '1.5.22+ (1.x)', installed: false, verified: false, actualVersion: null,
    problem: { code: 'unavailable', message: expect.stringMatching(/could not start a compatible Antigravity CLI/) } });
  expect(JSON.stringify(status)).not.toContain('private path');
});

test('catalog rejects drift and forged entitlement while preserving free-text custom choices', () => {
  const catalog = { models: [{ id: 'custom/model', name: 'Custom model' }, { id: 'gpt-oss-120b', name: 'GPT-OSS 120B' }], entitlementVerified: false };
  const normalized = normalizeAntigravityCatalog(catalog);
  expect(normalized[0]).toMatchObject({
    id: 'custom/model',
    inputModalities: ['text', 'image'],
    visionInputCapability: 'supported',
    supportsTools: true,
  });
  expect(normalized[1]).toMatchObject({
    id: 'gpt-oss-120b',
    inputModalities: ['text'],
    visionInputCapability: 'unsupported',
    supportsTools: true,
  });
  for (const value of [null, [], { ...catalog, entitlementVerified: true }, { models: [] }, { models: [{ id: 'bad\nslug', name: 'Bad' }] }]) {
    expect(() => normalizeAntigravityCatalog(value)).toThrow(/unsupported model catalog/);
  }
});
