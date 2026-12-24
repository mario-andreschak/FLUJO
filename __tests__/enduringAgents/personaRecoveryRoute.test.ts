import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { promises as fs } from 'node:fs';
import { ensureWorkspaceDirs, getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { PersonaRecoveryError } from '@/backend/services/enduringAgents/personaRecoveryError';

const captureMock = jest.fn();
const previewMock = jest.fn();
const restoreMock = jest.fn();
const unlockMock = jest.fn();
const workerMock = jest.fn();
const originalSnapshotControlToken = process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN;
const fixtureControlToken = 'persona-recovery-fixture-control';
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: () => unlockMock() }));
jest.mock('@/backend/services/workspace/workerMode', () => ({
  isWorkerMode: () => workerMock(),
  assertWorkerRequestReady: () => null,
  waitForWorkerRequestReady: async () => null,
}));
jest.mock('@/backend/services/enduringAgents/personaRecoveryCapture', () => ({ capturePersonaRecovery: (...args: unknown[]) => captureMock(...args) }));
jest.mock('@/backend/services/enduringAgents/personaRecoveryRestore', () => ({
  previewPersonaRecovery: (...args: unknown[]) => previewMock(...args), restorePersonaRecovery: (...args: unknown[]) => restoreMock(...args),
}));

import { POST } from '@/app/api/persona-recovery/route';

const uploadsLeft = () => fs.readdir(`${getWorkspaceDataDir('recovery-route-a')}/uploads`).catch(() => []);

function request(action: string, options: { query?: string; headers?: Record<string, string>; body?: Uint8Array; origin?: string } = {}) {
  return new NextRequest(`http://localhost:4285/api/persona-recovery${options.query ?? '?workspace=recovery-route-a&destination=new-workspace'}`, {
    method: 'POST', headers: { host: 'localhost:4285', origin: options.origin ?? 'http://localhost:4285',
      'x-persona-recovery-action': action, ...options.headers }, body: options.body ? new Uint8Array(options.body) : undefined,
  });
}

describe('Persona recovery HTTP boundary', () => {
  beforeEach(async () => {
    jest.clearAllMocks(); unlockMock.mockResolvedValue(undefined); workerMock.mockReturnValue(false);
    delete process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN;
    await ensureWorkspaceDirs('recovery-route-a'); await ensureWorkspaceDirs('recovery-route-b');
  });
  afterEach(() => {
    if (originalSnapshotControlToken === undefined) delete process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN;
    else process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN = originalSnapshotControlToken;
  });

  it('captures the explicitly selected workspace and returns no-store binary bytes with an inspectable summary', async () => {
    captureMock.mockImplementation(async (archive: string) => {
      await fs.writeFile(archive, 'zip');
      return { size: 3, leftOut: Array.from({ length: 7 }, (_, index) => ({ name: `link-${index}`, reason: 'link' })), manifest: { sourceWorkspace: getCurrentWorkspace(), captureId: 'capture-id', capturedAt: 1, counts: { personas: 2 } } };
    });
    const response = await POST(request('capture', { query: '?workspace=recovery-route-b' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('zip');
    expect(JSON.parse(decodeURIComponent(response.headers.get('x-flujo-persona-recovery-summary')!)))
      .toMatchObject({
        sourceWorkspace: 'recovery-route-b', archiveBytes: 3, counts: { personas: 2 },
        leftOut: { count: 7, names: ['link-0', 'link-1', 'link-2', 'link-3', 'link-4'] },
      });
  });

  it('rejects foreign origins, locked data and implicit/missing workspaces before recovery work', async () => {
    expect((await POST(request('capture', { origin: 'https://external.example' }))).status).toBe(403);
    unlockMock.mockResolvedValueOnce(NextResponse.json({}, { status: 423 }));
    expect((await POST(request('capture'))).status).toBe(423);
    expect((await POST(request('capture', { query: '' }))).status).toBe(400);
    expect((await POST(request('capture', { query: '?workspace=does-not-exist' }))).status).toBe(404);
    expect(captureMock).not.toHaveBeenCalled();
  });

  it.each([
    ['unconfigured worker control', undefined, undefined, 503],
    ['missing worker bearer', fixtureControlToken, undefined, 401],
    ['invalid worker bearer', fixtureControlToken, 'incorrect-fixture-bearer', 401],
    ['authenticated worker', fixtureControlToken, fixtureControlToken, 403],
  ] as const)('rejects %s before Persona capture, preview or restore', async (_label, configured, bearer, expectedStatus) => {
    // Both the workspace admission wrapper and the handler observe the same profile.
    workerMock.mockReturnValue(true);
    if (configured !== undefined) process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN = configured;
    for (const action of ['capture', 'inspect', 'restore']) {
      const response = await POST(request(action, {
        ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
      }));
      expect(response.status).toBe(expectedStatus);
      if (expectedStatus === 403) {
        expect(await response.json()).toEqual({ error: 'Persona recovery is unavailable on execution workers.' });
        expect(response.headers.get('cache-control')).toBe('no-store');
      } else expect(unlockMock).not.toHaveBeenCalled();
    }
    expect(captureMock).not.toHaveBeenCalled();
    expect(previewMock).not.toHaveBeenCalled();
    expect(restoreMock).not.toHaveBeenCalled();
  });

  it('rejects empty or incomplete uploads and invalid destinations, and keeps nothing of them', async () => {
    for (const options of [
      { body: new Uint8Array() }, { headers: { 'content-length': '3' }, body: new Uint8Array(1) },
      { query: '?workspace=recovery-route-a&destination=../bad', body: new Uint8Array(1) },
    ]) expect((await POST(request('inspect', options))).status).toBe(400);
    expect(previewMock).not.toHaveBeenCalled(); expect(restoreMock).not.toHaveBeenCalled();
    expect(await uploadsLeft()).toEqual([]);
  });

  it('keeps preview read-only and passes the archive and destination to publication', async () => {
    const received: Buffer[] = [];
    previewMock.mockImplementation(async (archive: string) => { received.push(await fs.readFile(archive)); return { destinationExists: false }; });
    expect(await (await POST(request('inspect', { body: new Uint8Array([1, 2]) }))).json()).toEqual({ destinationExists: false });
    expect(restoreMock).not.toHaveBeenCalled();
    restoreMock.mockImplementation(async (archive: string) => { received.push(await fs.readFile(archive)); return { workspace: 'new-workspace', kept: [] }; });
    const response = await POST(request('restore', { body: new Uint8Array([1, 2]) }));
    expect(response.status).toBe(200);
    expect(received).toEqual([Buffer.from([1, 2]), Buffer.from([1, 2])]);
    expect(await uploadsLeft()).toEqual([]);
    expect(restoreMock).toHaveBeenCalledWith(expect.any(String), 'new-workspace', expect.objectContaining({ signal: expect.anything() }));
  });

  it('returns actionable validation errors without exposing unexpected storage errors', async () => {
    previewMock.mockImplementationOnce(() => { throw new PersonaRecoveryError('Recovery manifest does not match its complete contents.'); });
    let response = await POST(request('inspect', { body: new Uint8Array([1]) }));
    expect(response.status).toBe(400); expect((await response.json()).error).toContain('manifest');
    previewMock.mockImplementationOnce(() => { throw new ZodError([]); });
    response = await POST(request('inspect', { body: new Uint8Array([1]) }));
    expect(response.status).toBe(400); expect((await response.json()).error).toContain('unsupported records');
    captureMock.mockRejectedValueOnce(new Error('EACCES C:/private/account-name/data'));
    response = await POST(request('capture'));
    expect(response.status).toBe(500); expect(JSON.stringify(await response.json())).not.toContain('private');
  });
});
