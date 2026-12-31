import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createWorkspace,
  listWorkspaces,
  readWorkspaceMetadata,
  runWithWorkspace,
  updateWorkspaceRoots,
} from '@/utils/workspace';
import {
  addProject,
  bindChatProject,
  getChatProject,
  loadProjectState,
  loadWorkspaceProjectRoots,
  isProjectAwareServer,
  removeProject,
  folderOfWork,
  setActiveProject,
} from '@/backend/services/projects/projectStore';
import { folderOfChat, inFolderOfAsker } from '@/backend/services/projects/chatFolder';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';

describe('workspace projects', () => {
  let dataRoot: string;
  let priorDataDir: string | undefined;
  let one: string;
  let two: string;
  const inWorkspace = <T>(fn: () => Promise<T>) => runWithWorkspace('side', fn);
  const chatProjectsDir = () => path.join(dataRoot, 'workspaces', 'side', 'db', 'chat-projects');
  const storedChatIds = async () => {
    try {
      return (await fs.readdir(chatProjectsDir()))
        .filter(file => /^[A-Za-z0-9_-]+\.json$/.test(file))
        .map(file => file.slice(0, -'.json'.length))
        .sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  };

  beforeEach(async () => {
    priorDataDir = process.env.FLUJO_DATA_DIR;
    dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-projects-'));
    process.env.FLUJO_DATA_DIR = dataRoot;
    one = path.join(dataRoot, 'code', 'one');
    two = path.join(dataRoot, 'code', 'two');
    await fs.mkdir(one, { recursive: true });
    await fs.mkdir(two, { recursive: true });
    await createWorkspace('side');
  });

  afterEach(async () => {
    if (priorDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = priorDataDir;
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('adds folders as projects and tracks the one new chats start in', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => addProject(two));
    await expect(inWorkspace(loadProjectState)).resolves.toEqual({ projects: [one, two], activeProject: two });

    await inWorkspace(() => setActiveProject(one));
    expect((await listWorkspaces()).find(w => w.name === 'side')).toMatchObject({ roots: [one, two], activeProject: one });
    await expect(inWorkspace(() => setActiveProject(dataRoot))).rejects.toMatchObject({ code: 'folder-not-here' });
    await expect(inWorkspace(() => addProject(path.join(dataRoot, 'missing')))).rejects.toMatchObject({ code: 'WORKSPACE_INVALID_ROOTS' });
  });

  it('keeps more than 64 project folders', async () => {
    const projects = Array.from({ length: 65 }, (_item, index) => path.join(dataRoot, 'many', String(index)));
    await Promise.all(projects.map(project => fs.mkdir(project, { recursive: true })));
    await updateWorkspaceRoots('side', projects);
    expect((await readWorkspaceMetadata('side')).roots).toEqual(projects);
  });

  it('gives a chat no folder that nobody chose, and keeps the one an older FLUJO wrote down', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => addProject(two));
    await fs.mkdir(chatProjectsDir(), { recursive: true });
    await fs.writeFile(path.join(chatProjectsDir(), 'from-older.json'), JSON.stringify({ version: 1, project: one, path: one }), 'utf8');
    await expect(inWorkspace(() => folderOfWork('from-older'))).resolves.toBe(one);
    await expect(inWorkspace(() => folderOfChat('from-older'))).resolves.toEqual({ path: one, name: 'one' });

    await expect(inWorkspace(() => folderOfWork('chat-1'))).resolves.toBeUndefined();
    await expect(inWorkspace(() => folderOfChat('chat-1'))).resolves.toBeUndefined();
    await expect(storedChatIds()).resolves.not.toContain('chat-1');
  });

  it('lets work a chat asks for run in the folder of that chat, and leaves no note when it keeps no chat', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => bindChatProject('asker', one));
    const folderOf = async (id: string | undefined) => ({ id, folder: await folderOfWork(id!) });
    const { id, folder } = await inWorkspace(() => inFolderOfAsker('asker', undefined, folderOf));
    expect(folder).toBe(one);
    await expect(inWorkspace(() => folderOfWork(id!))).resolves.toBeUndefined();
    await inWorkspace(() => inFolderOfAsker('asker', 'saved', folderOf));
    await expect(inWorkspace(() => folderOfWork('saved'))).resolves.toBe(one);
  });

  it('keeps explicit bindings', async () => {
    await inWorkspace(() => addProject(one));
    const worktree = path.join(dataRoot, 'code', 'one.worktrees', 'feat');
    await fs.mkdir(worktree, { recursive: true });
    await inWorkspace(() => bindChatProject('chat-1', one, worktree));
    await expect(inWorkspace(() => getChatProject('chat-1'))).resolves.toEqual({ project: one, path: worktree });
    // A vanished worktree falls back to the project's main checkout.
    await fs.rm(worktree, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await expect(inWorkspace(() => getChatProject('chat-1'))).resolves.toEqual({ project: one, path: one });
  });

  it('treats conversation ids that name Object members like any other id', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => bindChatProject('constructor', one));
    await expect(inWorkspace(() => folderOfWork('constructor'))).resolves.toBe(one);
    await expect(inWorkspace(() => getChatProject('toString'))).resolves.toBeUndefined();
    await expect(storedChatIds()).resolves.toEqual(['constructor']);
  });

  it('keeps each chat folder beside the chat, never in the shared workspace file', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => bindChatProject('chat-1', one));
    await updateWorkspaceRoots('side', [one, two]);
    const metadata = await readWorkspaceMetadata('side');
    expect(metadata).toMatchObject({ roots: [one, two], activeProject: one });
    expect(metadata).not.toHaveProperty('chatProjects');
    await expect(inWorkspace(() => getChatProject('chat-1'))).resolves.toEqual({ project: one, path: one });
  });

  it('never re-pins a chat whose project was removed', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => addProject(two));
    await inWorkspace(() => bindChatProject('chat-2', two));
    await inWorkspace(() => removeProject(two));
    await inWorkspace(() => setActiveProject(one));
    await expect(inWorkspace(loadProjectState)).resolves.toEqual({ projects: [one], activeProject: one });
    await expect(inWorkspace(() => getChatProject('chat-2'))).resolves.toBeUndefined();
    // Bound before: no folder at all rather than silently moving to `one`.
    await expect(inWorkspace(() => folderOfWork('chat-2'))).resolves.toBeUndefined();
    await expect(fs.stat(two)).resolves.toBeTruthy();

    // Re-adding the project revives the chat's binding.
    await inWorkspace(() => addProject(two));
    await expect(inWorkspace(() => folderOfWork('chat-2'))).resolves.toBe(two);
  });

  it('keeps the data directory default until a project is explicitly chosen', async () => {
    // Folders configured through the workspace editor do not become active implicitly.
    await updateWorkspaceRoots('side', [one, two]);
    await expect(inWorkspace(loadProjectState)).resolves.toEqual({ projects: [one, two], activeProject: undefined });
    await expect(inWorkspace(() => folderOfWork('chat-1'))).resolves.toBeUndefined();
    expect((await listWorkspaces()).find(w => w.name === 'side')?.activeProject).toBeUndefined();
  });

  it('runs subflow lanes in their root chat folder without binding each lane', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => addProject(two));
    const worktree = path.join(dataRoot, 'code', 'one.worktrees', 'feat');
    await fs.mkdir(worktree, { recursive: true });
    await inWorkspace(() => bindChatProject('root-chat', one, worktree));
    const states = await inWorkspace(async () => getConversationStates());
    states.set('lane-1', { conversationId: 'lane-1', rootConversationId: 'root-chat' } as unknown as SharedState);
    try {
      // The sidebar selects `two`, but the lane works where its chat works.
      await expect(inWorkspace(() => folderOfWork('lane-1'))).resolves.toBe(worktree);
      await expect(storedChatIds()).resolves.toEqual(['root-chat']);
    } finally {
      states.delete('lane-1');
    }
  });

  it('lets a workspace save repair an unreadable metadata file', async () => {
    const metadataPath = path.join(dataRoot, 'workspaces', 'side', '.workspace.json');
    await fs.writeFile(metadataPath, '{"roots": [', 'utf8');
    await updateWorkspaceRoots('side', [one]);
    await expect(readWorkspaceMetadata('side')).resolves.toEqual({ roots: [one] });
  });

  it('serializes concurrent metadata writes without losing updates', async () => {
    await Promise.all([one, two].map(folder => inWorkspace(() => addProject(folder))));
    await Promise.all(Array.from({ length: 12 }, (_, index) => inWorkspace(() => bindChatProject(`chat-${index}`, two))));
    expect((await readWorkspaceMetadata('side')).roots).toEqual(expect.arrayContaining([one, two]));
    await expect(storedChatIds()).resolves.toHaveLength(12);
  });

  it('keeps the folder of every chat, with no limit on how many chats a workspace has', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => addProject(two));
    // 2000 chats already keep a folder (written directly: the store's own
    // writes are covered elsewhere), then one more chat picks one.
    await fs.mkdir(chatProjectsDir(), { recursive: true });
    const record = JSON.stringify({ version: 1, project: one, path: one });
    await Promise.all(Array.from({ length: 2000 }, (_, index) =>
      fs.writeFile(path.join(chatProjectsDir(), `chat-${index}.json`), record, 'utf8')));
    await inWorkspace(() => bindChatProject('chat-2000', one));
    // The oldest choice survives: the previous shared list dropped it past 2000 chats.
    await expect(inWorkspace(() => folderOfWork('chat-0'))).resolves.toBe(one);
    await expect(inWorkspace(() => getChatProject('chat-2000'))).resolves.toEqual({ project: one, path: one });
    await expect(storedChatIds()).resolves.toHaveLength(2001);
  });

  it('gives a chat whose folder record is unreadable no folder instead of moving it', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => addProject(two));
    await inWorkspace(() => bindChatProject('chat-1', one));
    await fs.writeFile(path.join(chatProjectsDir(), 'chat-1.json'), '{"project": ', 'utf8');
    await expect(inWorkspace(() => folderOfWork('chat-1'))).resolves.toBeUndefined();
    // Picking a folder again repairs it.
    await inWorkspace(() => bindChatProject('chat-1', two));
    await expect(inWorkspace(() => folderOfWork('chat-1'))).resolves.toBe(two);
  });

  it('exposes the active project first plus existing worktree folders as roots', async () => {
    await inWorkspace(() => addProject(one));
    await inWorkspace(() => addProject(two));
    await fs.mkdir(path.join(dataRoot, 'code', 'one.worktrees'));
    await expect(inWorkspace(loadWorkspaceProjectRoots)).resolves.toEqual([
      two,
      one,
      path.join(dataRoot, 'code', 'one.worktrees'),
    ]);
  });

  it('sends the chat folder only to the local shipped bash and filesystem servers', async () => {
    await inWorkspace(() => addProject(one));
    const shipped = (internalPackage: string, extra: Partial<MCPServerConfig> = {}) => ({
      name: 'x', transport: 'stdio', command: 'node', args: [], env: {}, internalPackage, ...extra,
    }) as unknown as MCPServerConfig;
    expect(isProjectAwareServer(shipped('@mario.andreschak/mcp-bash'))).toBe(true);
    await inWorkspace(() => bindChatProject('c', one));
    await expect(inWorkspace(() => folderOfWork('c'))).resolves.toBe(one);
    expect(isProjectAwareServer(shipped('@mario.andreschak/mcp-flujo'))).toBe(false);
    expect(isProjectAwareServer(shipped('@mario.andreschak/mcp-bash', { isolation: {} } as Partial<MCPServerConfig>))).toBe(false);
    expect(isProjectAwareServer(null)).toBe(false);
  });
});
