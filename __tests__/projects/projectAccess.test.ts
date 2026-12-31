import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/backend/services/mcp/roots', () => ({ loadMcpFolderAccess: jest.fn(async () => 'off') }));

import { loadMcpFolderAccess } from '@/backend/services/mcp/roots';
import { createWorkspace, runWithWorkspace } from '@/utils/workspace';
import { addProject } from '@/backend/services/projects/projectStore';
import { assertAgentsCanWorkIn, chatFolderUse } from '@/backend/services/projects/projectAccess';

const folderAccess = loadMcpFolderAccess as jest.MockedFunction<typeof loadMcpFolderAccess>;

describe('whether agents can work in a chat folder', () => {
  let dataRoot: string;
  let priorDataDir: string | undefined;
  let project: string;
  let ownWorktree: string;
  let otherWorktree: string;
  const inWorkspace = <T>(fn: () => Promise<T>) => runWithWorkspace('side', fn);

  beforeEach(async () => {
    priorDataDir = process.env.FLUJO_DATA_DIR;
    dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-project-access-'));
    process.env.FLUJO_DATA_DIR = dataRoot;
    project = path.join(dataRoot, 'code', 'app');
    ownWorktree = path.join(dataRoot, 'code', 'app.worktrees', 'feat');
    otherWorktree = path.join(dataRoot, 'elsewhere', 'agent-run');
    await Promise.all([project, ownWorktree, otherWorktree].map(folder => fs.mkdir(folder, { recursive: true })));
    await createWorkspace('side');
    await inWorkspace(() => addProject(project));
    folderAccess.mockResolvedValue('off');
  });

  afterEach(async () => {
    if (priorDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = priorDataDir;
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('allows any folder while folder restrictions are off', async () => {
    await expect(inWorkspace(() => assertAgentsCanWorkIn(otherWorktree))).resolves.toBeUndefined();
    await expect(inWorkspace(() => chatFolderUse(otherWorktree))).resolves.toEqual({ missing: false, agentsCanWork: true });
  });

  it('allows the chat folder anywhere under "auto", where its calls get that folder too', async () => {
    folderAccess.mockResolvedValue('auto');
    await expect(inWorkspace(() => assertAgentsCanWorkIn(otherWorktree))).resolves.toBeUndefined();
    await expect(inWorkspace(() => chatFolderUse(otherWorktree))).resolves.toEqual({ missing: false, agentsCanWork: true });
  });

  it('refuses a worktree outside the projects under "always", saying how to fix it', async () => {
    folderAccess.mockResolvedValue('always');
    await expect(inWorkspace(() => assertAgentsCanWorkIn(project))).resolves.toBeUndefined();
    await expect(inWorkspace(() => assertAgentsCanWorkIn(ownWorktree))).resolves.toBeUndefined();
    await expect(inWorkspace(() => assertAgentsCanWorkIn(otherWorktree))).rejects.toMatchObject({
      code: 'folder-not-allowed',
      message: expect.stringMatching(/Folders apps may use.*Add it as a project.*"Every folder"/),
    });
  });

  it('flags a chat folder the agents cannot use, so the chip can warn', async () => {
    folderAccess.mockResolvedValue('always');
    await expect(inWorkspace(() => chatFolderUse(otherWorktree))).resolves.toEqual({ missing: false, agentsCanWork: false });
    await expect(inWorkspace(() => chatFolderUse(ownWorktree))).resolves.toEqual({ missing: false, agentsCanWork: true });
  });

  it('flags a project folder that was deleted or whose drive is gone', async () => {
    await fs.rm(project, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await expect(inWorkspace(() => chatFolderUse(project))).resolves.toEqual({ missing: true, agentsCanWork: true });
  });
});
