const mockStartSandboxServer = jest.fn();
const mockEnsureAllWorkspacesInitialized = jest.fn<Promise<void>, []>();
const mockLoadAccountsState = jest.fn<Promise<{ mode: string }>, []>();
let sandboxImportFailures = 0;
let backendImportFailures = 0;

function chunkRace(): never {
  throw new TypeError("Cannot read properties of undefined (reading 'length')");
}

jest.mock('@/backend/services/security/ownerStartup', () => ({ assertWorkerStartup: () => undefined }));
jest.mock('@/backend/execution/extensions', () => ({ executionExtensionAdapter: () => undefined }));
jest.mock('@/backend/services/workspace/migration', () => ({ migrateWorkspaceLayout: async () => undefined }));
jest.mock('@/backend/services/workspace/layoutReadiness', () => ({ waitForWorkspaceLayoutReady: async () => undefined }));
jest.mock('@/backend/services/accounts/store', () => ({ loadAccountsState: () => mockLoadAccountsState() }));
jest.mock('@/backend/mcpApps/sandboxServer', () => {
  if (sandboxImportFailures > 0) {
    sandboxImportFailures -= 1;
    chunkRace();
  }
  return { startSandboxServer: () => mockStartSandboxServer() };
});
jest.mock('@/backend/init', () => {
  if (backendImportFailures > 0) {
    backendImportFailures -= 1;
    chunkRace();
  }
  return { ensureAllWorkspacesInitialized: () => mockEnsureAllWorkspacesInitialized() };
});

import { startupRetryDelay } from '@/backend/startup';
import { initializeNodeRuntime } from '@/instrumentation-node';

async function settle(): Promise<void> {
  await jest.advanceTimersByTimeAsync(0);
}

async function advance(ms: number): Promise<void> {
  await jest.advanceTimersByTimeAsync(ms);
  await settle();
}

describe('Node instrumentation startup retry (#1642)', () => {
  let errors: jest.SpyInstance;
  let infos: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    jest.clearAllMocks();
    sandboxImportFailures = 0;
    backendImportFailures = 0;
    mockEnsureAllWorkspacesInitialized.mockResolvedValue(undefined);
    mockLoadAccountsState.mockResolvedValue({ mode: 'off' });
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    infos = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errors.mockRestore();
    infos.mockRestore();
    jest.useRealTimers();
  });

  const printed = (spy: jest.SpyInstance) => spy.mock.calls.map(call => String(call[0]));

  it('waits one second, then twice as long each time, up to a minute', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(startupRetryDelay))
      .toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  });

  it('leaves the network out of the report about this process, so nobody waits for the names of all connections', async () => {
    await initializeNodeRuntime();
    expect(process.report.getReport()).not.toHaveProperty('header.networkInterfaces');
  });

  it('tries the workspace startup again after the backend import fails once', async () => {
    backendImportFailures = 1;
    await initializeNodeRuntime();
    await settle();

    expect(mockEnsureAllWorkspacesInitialized).not.toHaveBeenCalled();
    expect(printed(errors).some(line => line.includes('workspace initialization failed'))).toBe(true);

    await advance(1_000);

    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(1);
  });

  it('keeps trying with a growing wait until the workspace startup succeeds', async () => {
    mockEnsureAllWorkspacesInitialized
      .mockRejectedValueOnce(new Error('listing failed'))
      .mockRejectedValueOnce(new Error('listing failed'))
      .mockResolvedValue(undefined);
    await initializeNodeRuntime();
    await settle();
    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(1);

    await advance(999);
    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(2);
    await advance(1_999);
    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(3);

    await advance(60_000);
    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(3);
    expect(printed(infos)).toEqual([expect.stringMatching(/^Open it in your browser: http:\/\/localhost:\d+\nYour data is in /)]);
  });

  it('leaves all work as it is while the list of people is missing, and goes on with it as soon as the list is back', async () => {
    mockLoadAccountsState.mockResolvedValue({ mode: 'damaged' });
    await initializeNodeRuntime();
    await advance(24 * 60 * 60_000);
    expect(mockEnsureAllWorkspacesInitialized).not.toHaveBeenCalled();
    expect(mockStartSandboxServer).toHaveBeenCalledTimes(1);

    mockLoadAccountsState.mockResolvedValue({ mode: 'on' });
    await advance(2_000);
    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(1);
    expect(printed(errors)).toEqual([]);
  });

  it('tries the sandbox import again without holding up the workspace startup', async () => {
    sandboxImportFailures = 1;
    await initializeNodeRuntime();
    await settle();

    expect(mockEnsureAllWorkspacesInitialized).toHaveBeenCalledTimes(1);
    expect(mockStartSandboxServer).not.toHaveBeenCalled();

    await advance(1_000);

    expect(mockStartSandboxServer).toHaveBeenCalledTimes(1);
  });
});
