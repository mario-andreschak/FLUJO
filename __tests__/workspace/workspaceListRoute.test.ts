import os from 'node:os';

const mockEnsureWorkspaceLayoutReady = jest.fn(async () => undefined);
const mockWaitForWorkspaceLayoutRetry = jest.fn(async () => undefined);
const mockRetrying = jest.fn(() => false);
const mockFailedRepeatedly = jest.fn(() => false);
const diskFull = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
const mockLayoutError = jest.fn<unknown, []>(() => diskFull);
const mockListWorkspaces = jest.fn(async () => [
  { name: 'default-workspace', color: '#6656E8', isDefault: true },
]);
const mockCreateWorkspace = jest.fn(async (name: string) => ({
  name,
  color: '#10A8C3',
  isDefault: false,
}));
const mockRenameWorkspace = jest.fn(async (_name: string, newName: string) => ({
  name: newName,
  color: '#2E9E5B',
  isDefault: false,
}));
const mockDeleteWorkspace = jest.fn(async (_name: string) => undefined);
const mockUpdateWorkspaceRoots = jest.fn(async (name: string, roots: unknown) => ({
  name,
  color: '#2E9E5B',
  isDefault: false,
  roots,
}));

jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  getWorkspaceLayoutStatus: jest.fn(() => 'ready'),
  waitForWorkspaceLayoutReady: () => mockEnsureWorkspaceLayoutReady(),
  waitForWorkspaceLayoutRetry: () => mockWaitForWorkspaceLayoutRetry(),
  isWorkspaceLayoutRetrying: () => mockRetrying(),
  hasWorkspaceLayoutFailedRepeatedly: () => mockFailedRepeatedly(),
  workspaceLayoutFailure: () => mockLayoutError(),
}));

jest.mock('@/backend/services/mcp', () => ({
  mcpService: { notifyAllRootsChanged: jest.fn() },
}));

jest.mock('@/backend/services/workspace/workspaceDeletion', () => ({
  deleteWorkspace: (name: string) => mockDeleteWorkspace(name),
}));

jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  DEFAULT_WORKSPACE: 'default-workspace',
  listWorkspaces: () => mockListWorkspaces(),
  createNamedWorkspace: (name: string) => mockCreateWorkspace(name),
  renameWorkspace: (name: string, newName: string) => mockRenameWorkspace(name, newName),
  updateWorkspaceRoots: (name: string, roots: unknown) => mockUpdateWorkspaceRoots(name, roots),
}));

import { DELETE, GET, PATCH, POST } from '@/app/api/workspaces/route';
import { getWorkspaceLayoutStatus } from '@/backend/services/workspace/layoutReadiness';
import { mcpService } from '@/backend/services/mcp';
import { getDataDir } from '@/utils/paths';
import { WorkspaceMutationError } from '@/utils/workspace';

const mockGetWorkspaceLayoutStatus = getWorkspaceLayoutStatus as jest.MockedFunction<
  typeof getWorkspaceLayoutStatus
>;
const mockNotifyAllRootsChanged = mcpService.notifyAllRootsChanged as jest.MockedFunction<
  typeof mcpService.notifyAllRootsChanged
>;

describe('installation-wide workspace discovery route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetWorkspaceLayoutStatus.mockReturnValue('ready');
    mockEnsureWorkspaceLayoutReady.mockResolvedValue(undefined);
    mockRetrying.mockReturnValue(false);
    mockFailedRepeatedly.mockReturnValue(false);
  });

  it('waits for the layout before enumerating workspaces', async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(mockEnsureWorkspaceLayoutReady).toHaveBeenCalledTimes(1);
    expect(mockListWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('returns 503 instead of fabricating a default workspace on migration failure', async () => {
    mockEnsureWorkspaceLayoutReady.mockRejectedValueOnce(new Error('unsafe marker'));

    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('5');
    expect(mockListWorkspaces).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      error: 'Workspace storage is temporarily unavailable.',
    });
  });

  it('reports an active migration immediately instead of holding the shell request open', async () => {
    mockGetWorkspaceLayoutStatus.mockReturnValueOnce('preparing');

    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('2');
    expect(mockEnsureWorkspaceLayoutReady).not.toHaveBeenCalled();
    expect(mockListWorkspaces).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      error: 'Workspace data is being verified and migrated.',
      code: 'WORKSPACE_LAYOUT_PREPARING',
    });
  });

  it('waits for the next attempt of a failed preparation instead of refusing at once (#1452)', async () => {
    mockGetWorkspaceLayoutStatus.mockReturnValueOnce('failed').mockReturnValueOnce('ready');

    const response = await GET();

    expect(mockWaitForWorkspaceLayoutRetry).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(mockListWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('answers unavailable, not migrating, when the next attempt fails too', async () => {
    mockGetWorkspaceLayoutStatus.mockReturnValueOnce('failed').mockReturnValueOnce('failed');

    const response = await GET();

    expect(mockWaitForWorkspaceLayoutRetry).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: 'WORKSPACE_LAYOUT_UNAVAILABLE', problem: { kind: 'full', reason: 'ENOSPC: no space left on device' } });
    expect(mockListWorkspaces).not.toHaveBeenCalled();
  });

  it('says in a container which command gives the data folder back, and only when that helps', async () => {
    mockGetWorkspaceLayoutStatus.mockReturnValue('failed');
    const { FLUJO_CONTAINER: before } = process.env;
    process.env.FLUJO_CONTAINER = '1';
    const hostname = jest.spyOn(os, 'hostname');
    try {
      for (const [code, kind] of [['ENOSPC', 'full'], ['EROFS', 'permission']]) {
        mockLayoutError.mockReturnValueOnce(Object.assign(new Error(code), { code }));
        const { problem } = await (await GET()).json();
        expect(problem).toMatchObject({ kind });
        expect(problem).not.toHaveProperty('command');
      }
      for (const [nameOfContainer, command] of [['flujo', 'docker compose exec --user root flujo'], ['4f1c0a9be27d', 'docker exec --user root 4f1c0a9be27d']]) {
        hostname.mockReturnValue(nameOfContainer);
        mockLayoutError.mockReturnValueOnce(new Error('no lock', { cause: Object.assign(new Error('denied'), { code: 'EACCES' }) }));
        expect((await (await GET()).json()).problem).toMatchObject({
          kind: 'permission', folder: getDataDir(), command: `${command} chown -R node:node ${getDataDir()}`,
        });
      }
    } finally {
      hostname.mockRestore();
      if (before === undefined) delete process.env.FLUJO_CONTAINER; else process.env.FLUJO_CONTAINER = before;
    }
  });

  it('waits for a running retry and keeps answering migrating after a single failure', async () => {
    mockRetrying.mockReturnValue(true);
    mockGetWorkspaceLayoutStatus.mockReturnValue('preparing');

    const response = await GET();

    expect(mockWaitForWorkspaceLayoutRetry).toHaveBeenCalledTimes(1);
    await expect(response.json()).resolves.toMatchObject({ code: 'WORKSPACE_LAYOUT_PREPARING' });
  });

  it('answers unavailable while a retry runs once two attempts in a row have failed', async () => {
    mockRetrying.mockReturnValue(true);
    mockFailedRepeatedly.mockReturnValue(true);
    mockGetWorkspaceLayoutStatus.mockReturnValue('preparing');

    const response = await GET();

    expect(mockWaitForWorkspaceLayoutRetry).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: 'WORKSPACE_LAYOUT_UNAVAILABLE' });
  });

  it('creates a workspace and returns the authoritative list', async () => {
    const response = await POST(new Request('http://localhost/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name: 'research' }),
    }));

    expect(response.status).toBe(201);
    expect(mockCreateWorkspace).toHaveBeenCalledWith('research');
    expect(mockListWorkspaces).toHaveBeenCalledTimes(1);
    await expect(response.json()).resolves.toMatchObject({
      workspace: { name: 'research' },
      workspaces: [{ name: 'default-workspace' }],
    });
  });

  it('renames and deletes non-default workspaces', async () => {
    const renameResponse = await PATCH(new Request('http://localhost/api/workspaces', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'research', newName: 'planning' }),
    }));
    const deleteResponse = await DELETE(new Request('http://localhost/api/workspaces', {
      method: 'DELETE',
      body: JSON.stringify({ name: 'planning' }),
    }));

    expect(renameResponse.status).toBe(200);
    expect(deleteResponse.status).toBe(200);
    expect(mockRenameWorkspace).toHaveBeenCalledWith('research', 'planning');
    expect(mockDeleteWorkspace).toHaveBeenCalledWith('planning');
  });

  it('edits workspace roots and notifies connected MCP servers', async () => {
    const response = await PATCH(new Request('http://localhost/api/workspaces', {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'research',
        newName: 'planning',
        roots: ['/projects/one', '/projects/two'],
      }),
    }));

    expect(response.status).toBe(200);
    expect(mockUpdateWorkspaceRoots).toHaveBeenCalledWith(
      'planning',
      ['/projects/one', '/projects/two'],
    );
    expect(mockNotifyAllRootsChanged).toHaveBeenCalledTimes(1);
  });

  it.each([{}, { newName: 'research' }])('changes only the roots and leaves the name people see (%j)', async (sent) => {
    mockRenameWorkspace.mockClear();
    const change = (body: object) => PATCH(new Request('http://localhost/api/workspaces', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'research', roots: ['/projects/one'], ...body }),
    }));

    expect((await change(sent)).status).toBe(200);
    expect(mockRenameWorkspace).not.toHaveBeenCalled();
    expect(mockUpdateWorkspaceRoots).toHaveBeenLastCalledWith('research', ['/projects/one']);

    await change({ title: 'research' });
    expect(mockRenameWorkspace).toHaveBeenCalledWith('research', 'research');
  });

  it('reports the protected default workspace as forbidden', async () => {
    mockDeleteWorkspace.mockRejectedValueOnce(new WorkspaceMutationError(
      'DEFAULT_WORKSPACE_PROTECTED',
      'default-workspace cannot be deleted.',
    ));

    const response = await DELETE(new Request('http://localhost/api/workspaces', {
      method: 'DELETE',
      body: JSON.stringify({ name: 'default-workspace' }),
    }));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: 'DEFAULT_WORKSPACE_PROTECTED',
    });
  });
});
