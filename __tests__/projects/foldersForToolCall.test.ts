/**
 * Folder access "auto" (#1492): FLUJO limits each call of a project chat to
 * the configured roots; a chat without a project and the other modes send no
 * per-call limit (the roots/list answer already says it).
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkspace, runWithWorkspace } from '@/utils/workspace';
import { addProject, bindChatProject, getChatProject, removeProject } from '@/backend/services/projects/projectStore';
import type { MCPServerConfig } from '@/shared/types/mcp';

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: jest.fn(),
}));

import { loadItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { foldersForResourceList, foldersForToolCall } from '@/backend/services/mcp/roots';

const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend');

const bash = {
  name: 'bash', transport: 'stdio', command: 'node', args: [], env: {},
  internalPackage: '@mario.andreschak/mcp-bash',
} as unknown as MCPServerConfig;

describe('folders sent with a tool call', () => {
  let dataRoot: string;
  let priorDataDir: string | undefined;
  let project: string;
  let other: string;
  const inWorkspace = <T>(fn: () => Promise<T>) => runWithWorkspace('side', fn);
  const access = (folderAccess: string) => jest.mocked(loadItem).mockImplementation((async (key: StorageKey, fallback: unknown) => (
    key === StorageKey.SPEECH_SETTINGS ? { mcp: { folderAccess } } : actualStorage.loadItem(key, fallback)
  )) as typeof loadItem);

  beforeEach(async () => {
    priorDataDir = process.env.FLUJO_DATA_DIR;
    dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-call-folders-'));
    process.env.FLUJO_DATA_DIR = dataRoot;
    project = path.join(dataRoot, 'code', 'app');
    other = path.join(dataRoot, 'code', 'other');
    await fs.mkdir(project, { recursive: true });
    await fs.mkdir(other, { recursive: true });
    jest.mocked(loadItem).mockImplementation(actualStorage.loadItem);
    await createWorkspace('side');
  });

  afterEach(async () => {
    if (priorDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = priorDataDir;
    await fs.rm(dataRoot, { recursive: true, force: true });
  });

  it('limits a project chat under "auto" to the workspace projects', async () => {
    access('auto');
    await inWorkspace(() => addProject(other));
    await inWorkspace(() => addProject(project));
    await expect(inWorkspace(() => foldersForToolCall(bash, 'chat-1'))).resolves.toEqual({
      cwd: project,
      roots: [project, other],
    });
  });

  it("adds the chat's own worktree when it lies outside the projects", async () => {
    access('auto');
    const worktree = path.join(dataRoot, 'elsewhere', 'app-feature');
    await fs.mkdir(worktree, { recursive: true });
    await inWorkspace(() => addProject(project));
    await inWorkspace(() => bindChatProject('chat-1', project, worktree));
    await expect(inWorkspace(() => foldersForToolCall(bash, 'chat-1'))).resolves.toEqual({
      cwd: worktree,
      roots: [project, worktree],
    });
  });

  it('sends no limit for a chat without a project under "auto"', async () => {
    access('auto');
    await expect(inWorkspace(() => foldersForToolCall(bash, 'chat-1'))).resolves.toEqual({ cwd: undefined });
  });

  it('sends no limit for a chat whose project was removed', async () => {
    access('auto');
    await inWorkspace(() => addProject(project));
    await inWorkspace(() => addProject(other));
    await inWorkspace(() => bindChatProject('chat-1', project));
    await inWorkspace(() => removeProject(project));
    await expect(inWorkspace(() => foldersForToolCall(bash, 'chat-1'))).resolves.toEqual({ cwd: undefined });
  });

  it.each(['off', 'always'])('sends only the chat folder under "%s"', async (mode) => {
    access(mode);
    await inWorkspace(() => addProject(project));
    await expect(inWorkspace(() => foldersForToolCall(bash, 'chat-1'))).resolves.toEqual({ cwd: project });
  });

  it('limits the call to the projects under "auto" when the chat folder cannot be looked up', async () => {
    access('auto');
    await inWorkspace(() => addProject(project));
    const chatProjectsDir = path.join(dataRoot, 'workspaces', 'side', 'db', 'chat-projects');
    await fs.mkdir(chatProjectsDir, { recursive: true });
    await fs.writeFile(path.join(chatProjectsDir, 'chat-1.json'), '{ not json');
    const folders = await inWorkspace(() => foldersForToolCall(bash, 'chat-1'));
    expect(folders.cwd).toBeUndefined();
    expect(folders.roots).toEqual([project]);
  });

  it('gives a resource list the same folders without tying a new chat to the project picked in the sidebar', async () => {
    access('auto');
    await inWorkspace(() => addProject(project));
    const folders = { cwd: project, roots: [project] };
    await expect(inWorkspace(() => foldersForResourceList(bash, 'chat-1'))).resolves.toEqual(folders);
    await expect(inWorkspace(() => getChatProject('chat-1'))).resolves.toBeUndefined();
    await expect(inWorkspace(() => foldersForToolCall(bash, 'chat-1'))).resolves.toEqual(folders);
    await expect(inWorkspace(() => getChatProject('chat-1'))).resolves.toEqual({ project, path: project });
  });

  it('sends nothing to servers that do not take a chat folder', async () => {
    access('auto');
    await inWorkspace(() => addProject(project));
    const flujo = { ...bash, internalPackage: '@mario.andreschak/mcp-flujo' } as unknown as MCPServerConfig;
    await expect(inWorkspace(() => foldersForToolCall(flujo, 'chat-1'))).resolves.toEqual({ cwd: undefined });
    await expect(inWorkspace(() => foldersForToolCall(null, 'chat-1'))).resolves.toEqual({ cwd: undefined });
  });
});
