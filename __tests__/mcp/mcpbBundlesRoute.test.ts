/**
 * POST /api/mcp/bundles (#1230): local callers only, a file that was sent in
 * parts, plain words out, and the person's settings passed through untouched.
 */
import { NextRequest } from 'next/server';

jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: <T>(handler: T) => handler,
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));

const UPLOAD = '11111111-2222-4333-8444-555555555555';
const mockReview = jest.fn();
const mockInstall = jest.fn();
const mockRecordChange = jest.fn();
jest.mock('@/backend/services/mcp/mcpb/install', () => ({ reviewMcpbBundle: (...args: unknown[]) => mockReview(...args) }));
jest.mock('@/backend/services/mcp/appInstallations', () => ({ installFromBundle: (...args: unknown[]) => mockInstall(...args) }));
jest.mock('@/backend/services/sharedItems/guard', () => ({
  currentSharedEditor: async () => ({ id: 'ada' }),
  recordChange: (...args: unknown[]) => mockRecordChange(...args),
}));
jest.mock('@/backend/services/sharedItems/load', () => ({ loadSharedItem: async (_kind: string, name: string) => ({ name }) }));
jest.mock('@/backend/services/uploads', () => ({
  isUploadId: (id: unknown) => typeof id === 'string' && id.length === 36,
  uploadedFile: async (id: string) => id === '11111111-2222-4333-8444-555555555555' ? { path: `/uploads/${id}`, size: 10 } : undefined,
}));
jest.mock('@/backend/services/accounts/hostAccess', () => {
  class HostAccessRequiredError extends Error {
    readonly status = 403;
  }
  return { HostAccessRequiredError };
});

import { POST } from '@/app/api/mcp/bundles/route';
import { McpbError } from '@/backend/services/mcp/mcpb/manifest';
import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';

const request = (body: unknown, headers: Record<string, string> = { host: 'localhost:4200' }) =>
  POST(new NextRequest('http://localhost:4200/api/mcp/bundles', { method: 'POST', body: JSON.stringify(body), headers }));
const install = (more: Record<string, unknown> = {}) =>
  request({ action: 'install', uploadId: UPLOAD, reviewedDigest: 'abc', serverName: 'hello', userConfig: {}, ...more });

beforeEach(() => jest.clearAllMocks());

it('refuses a request from another website before reading the file', async () => {
  const response = await request({ action: 'review', uploadId: UPLOAD }, { host: 'localhost:4200', origin: 'https://evil.example' });
  expect(response.status).toBe(403);
  expect(mockReview).not.toHaveBeenCalled();
});

it('reviews the file that was sent', async () => {
  mockReview.mockResolvedValue({ digest: 'd', manifestName: 'hello' });
  const response = await request({ action: 'review', uploadId: UPLOAD });
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({ digest: 'd' });
  expect(mockReview).toHaveBeenCalledWith(`/uploads/${UPLOAD}`);
});

it('installs with the reviewed digest, name and settings, and writes a new app down as added', async () => {
  mockInstall.mockResolvedValueOnce({ serverName: 'hello', isNew: true }).mockResolvedValueOnce({ serverName: 'hello', isNew: false });
  const userConfig = { api_key: 'secret', roots: ['/a', '/b'] };
  const response = await install({ userConfig });
  expect([response.status, await response.json()]).toEqual([202, { serverName: 'hello' }]);
  expect(mockInstall).toHaveBeenCalledWith(UPLOAD, { reviewedDigest: 'abc', serverName: 'hello', userConfig });
  expect(mockRecordChange).toHaveBeenCalledWith({ id: 'ada' }, { kind: 'mcp-server', itemId: 'hello', action: 'created', before: null, after: { name: 'hello' } });
  expect((await install()).status).toBe(202);
  expect(mockRecordChange).toHaveBeenCalledTimes(1);
});

it('answers bundle problems with their words, code and fields', async () => {
  mockInstall.mockRejectedValue(new McpbError('Fill in "API key" before installing.', 'missing-config', 400, ['api_key']));
  const response = await install();
  expect(response.status).toBe(400);
  await expect(response.json()).resolves.toEqual({ error: 'Fill in "API key" before installing.', code: 'missing-config', fields: ['api_key'] });
});

it('answers 403 when the person may not start programs on this computer', async () => {
  mockInstall.mockRejectedValue(new HostAccessRequiredError('local-mcp-server'));
  const response = await install();
  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toMatchObject({ code: 'host-install-blocked' });
});

it('refuses settings that are not an object', async () => {
  expect((await install({ userConfig: [1, 2] })).status).toBe(400);
  expect(mockInstall).not.toHaveBeenCalled();
});

it.each([undefined, 'x', '../../etc/passwd', '11111111-2222-4333-8444-000000000000'])('asks for the file again when it is not there: %s', async uploadId => {
  const response = await request({ action: 'review', uploadId });
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toMatchObject({ code: 'not-a-bundle' });
});
