/** @jest-environment ./jest.environment.jsdom.cjs */
/**
 * FLUJO's own Antigravity reasons ("not signed in", an outdated agy) are
 * answers AI models shows, not faults: the browser logs them as information, so
 * a first visit to AI models does not raise the development error overlay
 * (#1478). Real failures are still errors.
 */
jest.mock('@/utils/logger', () => {
  const log = { debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { createLogger: () => log, sharedLog: log };
});

import { modelService } from '@/frontend/services/model';

const { sharedLog: mockLog } = jest.requireMock<{ sharedLog: Record<'debug' | 'verbose' | 'info' | 'warn' | 'error', jest.Mock> }>('@/utils/logger');

function answer(status: number, body: unknown) {
  global.fetch = jest.fn(async () => ({ ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body } as Response));
}

beforeEach(() => {
  for (const level of Object.values(mockLog)) level.mockReset();
});

it.each([
  ['nobody is signed in', 401, 'sign_in_required'],
  ['agy is too old', 503, 'agy_outdated'],
  ['only the first admin may use the sign-in', 403, 'antigravity_sign_in_one_person'],
])('logs "%s" as information and hands the reason on', async (_case, status, code) => {
  answer(status, { error: 'FLUJO explains it.', code });
  await expect(modelService.fetchProviderModels('', '', undefined, undefined, 'antigravity-cli', true))
    .rejects.toMatchObject({ message: 'FLUJO explains it.', data: { code } });
  expect(mockLog.error).not.toHaveBeenCalled();
  expect(mockLog.info).toHaveBeenCalled();
});

it('still logs a failure without FLUJO\'s reason as an error', async () => {
  answer(500, { error: 'Internal server error' });
  await expect(modelService.fetchProviderModels('', '', undefined, undefined, 'antigravity-cli', true)).rejects.toThrow('Internal server error');
  expect(mockLog.error).toHaveBeenCalled();
});
