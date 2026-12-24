import type { MCPShutdownReceipt } from '@/shared/types/mcp';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_WORKSPACE,
  WORKSPACE_SUBTREES,
  createWorkspace,
  ensureWorkspaceDirs,
  getCurrentWorkspace,
  isValidWorkspaceName,
  listWorkspaces,
  loadWorkspaceRoots,
  createNamedWorkspace,
  renameWorkspace,
  runWithWorkspace,
  updateWorkspaceRoots,
  workspaceExists,
} from '@/utils/workspace';
import { deleteWorkspace } from '@/backend/services/workspace/workspaceDeletion';
import { reconcilePersonaGoals, startPersonaGoalRuntime } from '@/backend/services/enduringAgents/goalRuntime';
import { mcpService } from '@/backend/services/mcp';
import { kvGet, kvSet } from '@/backend/services/kvStore';

describe('workspace path safety', () => {
  let dataRoot: string;
  let priorDataDir: string | undefined;

  beforeEach(async () => {
    priorDataDir = process.env.FLUJO_DATA_DIR;
    dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-workspace-paths-'));
    process.env.FLUJO_DATA_DIR = dataRoot;
  });

  afterEach(async () => {
    if (priorDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = priorDataDir;
    await fs.rm(dataRoot, { recursive: true, force: true });
  });

  it('a new workspace never sees the saved values of a deleted one with the same name', async () => {
    const inCustomer = <T>(task: () => Promise<T>) => runWithWorkspace('customer', task);
    await createWorkspace('customer');
    await inCustomer(() => kvSet('global', 'secret-plan', 'old customer'));
    await deleteWorkspace('customer');
    await createWorkspace('customer');
    expect(await inCustomer(() => kvGet('global', 'secret-plan'))).toBeUndefined();
    await inCustomer(() => kvSet('global', 'greeting', 'hello'));
    expect(await inCustomer(() => kvGet('global', 'secret-plan'))).toBeUndefined();
  });

  it('owns and creates every runtime data subtree', async () => {
    const expected = [
      'db',
      'mcp-servers',
      'userdata',
      'snapshots',
      'screenshots',
      'recordings',
      'browser-profile',
      'bash-utils',
      'artifacts',
    ];
    expect([...WORKSPACE_SUBTREES]).toEqual(expected);

    const root = await ensureWorkspaceDirs('complete-layout');
    for (const subtree of expected) {
      expect((await fs.lstat(path.join(root, subtree))).isDirectory()).toBe(true);
    }
  });

  it.each([
    'CON', 'con', 'PrN', 'AUX', 'nul', 'COM1', 'com9', 'LPT1', 'lpt9',
  ])('rejects the portable Windows device name %s', name => {
    expect(isValidWorkspaceName(name)).toBe(false);
  });

  it('allows ordinary identifiers that merely contain a reserved prefix', () => {
    expect(isValidWorkspaceName('console')).toBe(true);
    expect(isValidWorkspaceName('com10')).toBe(true);
    expect(isValidWorkspaceName('nul-data')).toBe(true);
  });

  it('refuses a differently-cased alias when creating a workspace', async () => {
    await ensureWorkspaceDirs('Research');
    await expect(ensureWorkspaceDirs('research')).rejects.toThrow(/case alias/i);
    await expect(workspaceExists('Research')).resolves.toBe(true);
    await expect(workspaceExists('research')).resolves.toBe(false);
  });

  it('does not enumerate ambiguous case aliases created out of band', async () => {
    await Promise.all([
      fs.mkdir(path.join(dataRoot, 'workspaces', 'Alpha'), { recursive: true }),
      fs.mkdir(path.join(dataRoot, 'workspaces', 'alpha'), { recursive: true }),
    ]);
    const aliases = (await fs.readdir(path.join(dataRoot, 'workspaces')))
      .filter(name => name.toLowerCase() === 'alpha');
    // A case-insensitive filesystem collapses the two mkdir calls, so there is
    // no ambiguous on-disk state to exercise on that host.
    if (aliases.length < 2) return;

    const names = (await listWorkspaces()).map(workspace => workspace.name);
    expect(names).not.toContain('Alpha');
    expect(names).not.toContain('alpha');
    await expect(workspaceExists('Alpha')).resolves.toBe(false);
    await expect(workspaceExists('alpha')).resolves.toBe(false);
  });

  it('rejects a workspace whose owned subtree is a symlink or junction', async () => {
    const defaultDb = path.join(dataRoot, 'workspaces', 'default-workspace', 'db');
    const research = path.join(dataRoot, 'workspaces', 'research');
    await Promise.all([
      fs.mkdir(defaultDb, { recursive: true }),
      fs.mkdir(research, { recursive: true }),
    ]);
    await fs.symlink(
      defaultDb,
      path.join(research, 'db'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    await expect(ensureWorkspaceDirs('research')).rejects.toThrow(/real directory|symlink|junction/i);
  });

  it('creates, renames, and deletes a workspace; its folder and data stay where they are during the rename', async () => {
    const created = await createWorkspace('research');
    expect(created).toMatchObject({ name: 'research', isDefault: false });
    await fs.writeFile(path.join(dataRoot, 'workspaces', 'research', 'userdata', 'note.txt'), 'kept');

    const renamed = await renameWorkspace('research', 'planning');
    expect(renamed).toMatchObject({ name: 'research', title: 'planning', isDefault: false });
    await expect(
      fs.readFile(path.join(dataRoot, 'workspaces', 'research', 'userdata', 'note.txt'), 'utf8'),
    ).resolves.toBe('kept');

    await deleteWorkspace('research');
    await expect(workspaceExists('research')).resolves.toBe(false);
  });

  it('stops the ongoing-goal poll before deleting its workspace', async () => {
    await createWorkspace('goal-runtime');
    await runWithWorkspace('goal-runtime', () => startPersonaGoalRuntime());
    await deleteWorkspace('goal-runtime');
    // A stale runtime poll used to recreate the deleted db directory.
    await runWithWorkspace('goal-runtime', () => reconcilePersonaGoals());
    await expect(workspaceExists('goal-runtime')).resolves.toBe(false);
  });

  it('disconnects workspace MCP processes before removing their files', async () => {
    await createWorkspace('mcp-runtime');
    const disconnect = jest.spyOn(mcpService, 'disconnectAll').mockImplementation(async () => {
      expect(getCurrentWorkspace()).toBe('mcp-runtime');
      return { closed: ['bash'], failed: [], shutdownReceipts: [] };
    });
    try {
      await deleteWorkspace('mcp-runtime');
      expect(disconnect).toHaveBeenCalledWith('workspace deletion');
      await expect(workspaceExists('mcp-runtime')).resolves.toBe(false);
    } finally { disconnect.mockRestore(); }
  });

  it('waits out a file a just-stopped process or the indexer still holds while deleting', async () => {
    const created = await createWorkspace('held-files');
    const workspaceDir = path.join(dataRoot, 'workspaces', created.name);
    const realRm = fs.rm.bind(fs);
    let held = 0;
    const rm = jest.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (path.resolve(String(target)) === path.resolve(workspaceDir) && held < 2) {
        held += 1;
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      }
      return realRm(target, options);
    });
    try {
      await deleteWorkspace('held-files');
      expect(held).toBe(2);
      await expect(workspaceExists('held-files')).resolves.toBe(false);
    } finally { rm.mockRestore(); }
  });

  it('keeps the workspace when MCP teardown is unconfirmed', async () => {
    const receipt: MCPShutdownReceipt = {
      schemaVersion: 1, runtimeId: 'fixture-runtime', workspace: 'busy-mcp', serverName: 'bash',
      generation: 1, observedAt: new Date().toISOString(), durationMs: 1,
      processOwnership: 'owned', exitOutcome: 'unknown', forced: false, errorClassification: 'exit_unobserved',
    };
    await createWorkspace('busy-mcp');
    const disconnect = jest.spyOn(mcpService, 'disconnectAll');
    try {
      for (const outcome of [
        { closed: [], failed: ['bash'], shutdownReceipts: [] },
        { closed: ['bash'], failed: [], shutdownReceipts: [receipt] },
        { closed: ['bash'], failed: [], shutdownReceipts: [{ ...receipt, exitOutcome: 'observed_exit' as const,
          isolation: { schemaVersion: 1 as const, generation: 'fixture-container', cleanupOutcome: 'unknown' as const } }] },
      ]) {
        disconnect.mockResolvedValue(outcome);
        await expect(deleteWorkspace('busy-mcp')).rejects.toThrow(/MCP server/);
        await expect(workspaceExists('busy-mcp')).resolves.toBe(true);
      }
    } finally { disconnect.mockRestore(); }
  });

  it('recreates missing subtrees and rejects a replacement junction after initialization', async () => {
    const root = await ensureWorkspaceDirs('revalidate-layout');
    const artifacts = path.join(root, 'artifacts');
    await fs.rmdir(artifacts);
    await ensureWorkspaceDirs('revalidate-layout');
    expect((await fs.lstat(artifacts)).isDirectory()).toBe(true);
    await fs.rmdir(artifacts);
    const foreign = await ensureWorkspaceDirs('foreign-layout');
    await fs.symlink(foreign, artifacts, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(ensureWorkspaceDirs('revalidate-layout')).rejects.toThrow(/real directory/i);
  });

  it('persists absolute workspace roots and carries them through a rename', async () => {
    const first = path.join(dataRoot, 'projects', 'one');
    const second = path.join(dataRoot, 'projects', 'two');
    await createWorkspace('research');

    const updated = await updateWorkspaceRoots('research', [first, second]);
    expect(updated.roots).toEqual([first, second]);
    await expect(loadWorkspaceRoots('research')).resolves.toEqual([first, second]);

    const renamed = await renameWorkspace('research', 'planning');
    expect(renamed.roots).toEqual([first, second]);
    await expect(updateWorkspaceRoots('research', ['relative/path'])).rejects.toMatchObject({
      code: 'WORKSPACE_INVALID_ROOTS',
    });
  });

  it('renames the first workspace, while it runs, and never deletes it', async () => {
    await ensureWorkspaceDirs(DEFAULT_WORKSPACE);
    await runWithWorkspace(DEFAULT_WORKSPACE, async () => {
      await kvSet('global', 'note', 'kept');
      await expect(renameWorkspace(DEFAULT_WORKSPACE, '  Zuhause  ')).resolves.toMatchObject({
        name: DEFAULT_WORKSPACE, title: 'Zuhause', isDefault: true,
      });
      expect(await kvGet('global', 'note')).toBe('kept');
    });
    expect((await renameWorkspace(DEFAULT_WORKSPACE, DEFAULT_WORKSPACE)).title).toBeUndefined();
    await expect(renameWorkspace(DEFAULT_WORKSPACE, '  ')).rejects.toMatchObject({ code: 'WORKSPACE_NAME_REQUIRED' });
    await expect(deleteWorkspace(DEFAULT_WORKSPACE)).rejects.toMatchObject({
      code: 'DEFAULT_WORKSPACE_PROTECTED',
    });
    await expect(workspaceExists(DEFAULT_WORKSPACE)).resolves.toBe(true);
  });

  it('creates and renames workspaces to any name, also one another workspace has, each in a folder of its own', async () => {
    await expect(createNamedWorkspace('Research')).resolves.toMatchObject({ name: 'Research' });
    const [second, third] = await Promise.all([createNamedWorkspace('research'), createNamedWorkspace('research')]);
    expect([second, third].map(({ name, title }) => ({ name, title })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'research-2', title: 'research' }, { name: 'research-3', title: 'research' },
    ]);
    await expect(createNamedWorkspace('Kunden Süd / 2026')).resolves.toMatchObject({ name: 'Kunden-Sud-2026', title: 'Kunden Süd / 2026' });
    await expect(createNamedWorkspace('客户')).resolves.toMatchObject({ name: 'workspace', title: '客户' });
    await expect(createNamedWorkspace(DEFAULT_WORKSPACE)).resolves.toMatchObject({ name: `${DEFAULT_WORKSPACE}-2`, title: DEFAULT_WORKSPACE });
    await expect(renameWorkspace('research-2', 'Kunden Süd / 2026')).resolves.toMatchObject({ name: 'research-2', title: 'Kunden Süd / 2026' });
    await expect(renameWorkspace('Research', 'RESEARCH')).resolves.toMatchObject({ name: 'Research', title: 'RESEARCH' });
  });
});
