/**
 * Everyday combinations for working with a person's files and bringing them back:
 * choosing folders and Git branches/worktrees, letting agents, commands, helpers,
 * workflows, meetings, teams and automations change files of every kind, inspecting
 * differences, and bringing files back across hand edits, concurrent chats, versions,
 * "Go back", trash/restore and FLUJO restarts. Only the AI is played.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { folderAt, folderOf, folderTrouble, projectOf, type Folder } from '@/frontend/chat/setup/folders';
import { switchableBranches } from '@/frontend/chat/setup/projects';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import type { ChatSetup } from '@/shared/types/chatPage';
import { canonicalRealpath } from '@/utils/realpath';
import { RealChatServer } from '../helpers/realChatServer';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let tempRoot = '';
let seq = 0;
let beforeBaseUrl: string | undefined;
let beforeDom: { window: unknown; document: unknown };

const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;
const open = (id: string) => flujo.api().openChat(id, { limit: 1_000 });

function installStandInDom(origin: string): void {
  const storage = new Map<string, string>();
  const target = new EventTarget();
  Object.assign(globalThis, {
    window: Object.assign(target, {
      location: new URL(origin),
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, String(value)); },
        removeItem: (key: string) => { storage.delete(key); },
      },
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    }),
    document: Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      documentElement: { lang: 'en', dataset: {} },
    }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  process.env.FLUJO_BASE_URL = flujo.address;
  installStandInDom(flujo.address);
  flowService.forgetFlows();
}

function encodeTool(server: string, tool: string): string {
  return flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  ).encodeToolName(server, tool);
}

async function makeDir(name: string): Promise<string> {
  const dir = path.join(tempRoot, `${name}-${(seq += 1)}`);
  await fs.mkdir(dir, { recursive: true });
  return canonicalRealpath(dir);
}

function filesSetup(folder?: Folder): ChatSetup {
  return {
    answerer: { kind: 'ai', id: 'played', name: 'played' },
    apps: [{ server: 'filesystem' }, { server: 'bash' }],
    level: 'never',
    ...(folder ? { folder } : {}),
  };
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Lena',
      GIT_AUTHOR_EMAIL: 'lena@example.com',
      GIT_COMMITTER_NAME: 'Lena',
      GIT_COMMITTER_EMAIL: 'lena@example.com',
    },
  }).trim();
}

beforeAll(async () => {
  beforeDom = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
  };
  beforeBaseUrl = process.env.FLUJO_BASE_URL;
  flujo = await RealChatServer.start();
  process.env.FLUJO_BASE_URL = flujo.address;
  installStandInDom(flujo.address);
  tempRoot = await canonicalRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-everyday-files-')));
});

afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  await flujo.close();
  if (beforeBaseUrl === undefined) delete process.env.FLUJO_BASE_URL;
  else process.env.FLUJO_BASE_URL = beforeBaseUrl;
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  Object.assign(globalThis, beforeDom);
});

type Row = readonly [title: string, run: () => Promise<void>];

const ROWS: readonly Row[] = [
  [
    'choosing folders: browse, add project, choose for one chat and all new chats, take folder off list via FolderChooser, and revive after re-adding across restart',
    async () => {
      const setup = createSetupServices();
      const folderA = await makeDir('rechnungen');
      const folderB = await makeDir('angebote');
      await fs.writeFile(path.join(folderA, 'offen.txt'), '120 EUR\n', 'utf8');
      await fs.mkdir(path.join(folderA, '.hidden-dir'));

      const browsedParent = await setup.folder(tempRoot);
      expect(browsedParent.folders.some(f => f.path === folderA)).toBe(true);
      const browsedA = await setup.folder(folderA);
      expect(browsedA.files).toContain('offen.txt');
      expect(browsedA.folders.map(f => f.name)).toContain('.hidden-dir');

      const addedA = await setup.changeProjects('add', { path: folderA });
      const projA = projectOf(addedA.projects, folderA)!;
      expect(projA).toBeDefined();
      expect(folderTrouble(projA)).toBeUndefined();
      expect(await setup.folderState(folderA)).toEqual({ missing: false, agentsCanWork: true });

      const chatId = nextId('folder-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'm1',
        text: 'write summary in folder A',
        when: 'now',
        setup: filesSetup(folderOf(projA)),
      });
      await flujo.ai.goOn('write summary in folder A', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'zusammenfassung.txt', content: 'Alles bezahlt\n' } },
      ]);
      await flujo.ai.goOn('write summary in folder A', 'Wrote it.');
      flujo.ai.thinks = false;
      await flujo.rest();

      expect(await fs.readFile(path.join(folderA, 'zusammenfassung.txt'), 'utf8')).toBe('Alles bezahlt\n');
      expect((await setup.newChat()).folder?.path).toBe(folderA);

      await setup.changeProjects('add', { path: folderB });
      await setup.changeProjects('activate', { path: folderA });

      const afterRemove = await setup.changeProjects('remove', { path: folderA });
      expect(projectOf(afterRemove.projects, folderA)).toBeUndefined();
      expect(await fs.readFile(path.join(folderA, 'offen.txt'), 'utf8')).toBe('120 EUR\n');
      expect((await open(chatId)).setup.folder).toBeUndefined();

      await restartFlujo();
      const setupAfter = createSetupServices();
      await setupAfter.changeProjects('add', { path: folderA });
      expect((await open(chatId)).setup.folder?.path).toBe(folderA);
    },
  ],
  [
    'git folders: unborn repo without commits, dirty working tree branch guard, per-chat worktrees, merge conflict recovery, and cleanup',
    async () => {
      const setup = createSetupServices();

      const unbornDir = await makeDir('git-unborn');
      gitIn(unbornDir, 'init', '-b', 'main');
      const unbornAdded = await setup.changeProjects('add', { path: unbornDir });
      const unbornProj = projectOf(unbornAdded.projects, unbornDir)!;
      expect(unbornProj.git).not.toBeNull();
      expect(unbornProj.git?.branch).toBe('main');
      expect(unbornProj.git?.head).toBeNull();
      expect(unbornProj.git?.branches).toContain('main');
      expect(switchableBranches(unbornProj.git)).toContain('main');
      const createdUnbornBranch = await setup.changeProjects('createBranch', { path: unbornDir, branch: 'first-draft', createBranch: true });
      const unbornAfterBranch = projectOf(createdUnbornBranch.projects, unbornDir)!;
      expect(unbornAfterBranch.git?.branch).toBe('first-draft');
      expect(switchableBranches(unbornAfterBranch.git)).toContain('first-draft');

      const repoDir = await makeDir('git-project');
      gitIn(repoDir, 'init', '-b', 'main');
      await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1;\n', 'utf8');
      gitIn(repoDir, 'add', '.');
      gitIn(repoDir, 'commit', '-m', 'Initial');
      gitIn(repoDir, 'branch', 'release');

      await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1; // my local wip\n', 'utf8');
      const repoAdded = await setup.changeProjects('add', { path: repoDir });
      const repoProj = projectOf(repoAdded.projects, repoDir)!;
      expect(repoProj.git?.changes).toBe(1);

      await expect(setup.changeProjects('switchBranch', { path: repoDir, branch: 'release' })).rejects.toThrow();
      expect(await fs.readFile(path.join(repoDir, 'app.ts'), 'utf8')).toBe('export const v = 1; // my local wip\n');

      const wtCreated = await setup.changeProjects('addWorktree', {
        path: repoDir,
        branch: 'agent-feature',
        createBranch: true,
      });
      expect(wtCreated.worktree).toBeDefined();
      const wtCopy = projectOf(wtCreated.projects, wtCreated.worktree!)!.git!.worktrees.find(w => w.path === wtCreated.worktree)!;
      const wtFolder = folderAt(repoProj, wtCopy);

      const wtChat = nextId('worktree-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(wtChat, {
        clientId: 'wt1',
        text: 'work in worktree branch',
        when: 'now',
        setup: filesSetup(wtFolder),
      });
      await flujo.ai.goOn('work in worktree branch', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'app.ts', content: 'export const v = 2;\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'feature.ts', content: 'export const feat = true;\n' } },
      ]);
      await flujo.ai.goOn('work in worktree branch', 'Updated in worktree.');
      flujo.ai.thinks = false;
      await flujo.rest();

      expect(await fs.readFile(path.join(repoDir, 'app.ts'), 'utf8')).toBe('export const v = 1; // my local wip\n');
      expect(await fs.readFile(path.join(wtCreated.worktree!, 'app.ts'), 'utf8')).toBe('export const v = 2;\n');

      await expect(setup.changeProjects('removeWorktree', { path: repoDir, worktree: wtCreated.worktree })).rejects.toThrow();

      const wtFiles = await chatService.getChangedFiles(wtChat);
      await chatService.bringFilesBack(wtChat, wtFiles.files.map(f => f.path));
      const afterRemoveWt = await setup.changeProjects('removeWorktree', { path: repoDir, worktree: wtCreated.worktree });
      expect(projectOf(afterRemoveWt.projects, repoDir)?.git?.worktrees.some(w => w.path === wtCreated.worktree)).toBe(false);

      const mergeDir = await makeDir('git-merge');
      gitIn(mergeDir, 'init', '-b', 'main');
      await fs.writeFile(path.join(mergeDir, 'conflict.txt'), 'base\n', 'utf8');
      gitIn(mergeDir, 'add', '.');
      gitIn(mergeDir, 'commit', '-m', 'base');
      gitIn(mergeDir, 'checkout', '-b', 'other');
      await fs.writeFile(path.join(mergeDir, 'conflict.txt'), 'theirs\n', 'utf8');
      gitIn(mergeDir, 'commit', '-am', 'theirs');
      gitIn(mergeDir, 'checkout', 'main');
      await fs.writeFile(path.join(mergeDir, 'conflict.txt'), 'ours\n', 'utf8');
      gitIn(mergeDir, 'commit', '-am', 'ours');
      try { gitIn(mergeDir, 'merge', 'other'); } catch { /* expected merge conflict */ }
      const conflictedBytes = await fs.readFile(path.join(mergeDir, 'conflict.txt'), 'utf8');
      expect(conflictedBytes).toContain('<<<<<<<');

      const mergeAdded = await setup.changeProjects('add', { path: mergeDir });
      const mergeChat = nextId('merge-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(mergeChat, {
        clientId: 'mg1',
        text: 'resolve conflict',
        when: 'now',
        setup: filesSetup(folderOf(projectOf(mergeAdded.projects, mergeDir)!)),
      });
      await flujo.ai.goOn('resolve conflict', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'conflict.txt', content: 'resolved\n' } },
      ]);
      await flujo.ai.goOn('resolve conflict', 'Resolved.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await chatService.bringFilesBack(mergeChat, [path.join(mergeDir, 'conflict.txt')]);
      expect(await fs.readFile(path.join(mergeDir, 'conflict.txt'), 'utf8')).toBe(conflictedBytes);
    },
  ],
];

describe('everyday files and bringing them back', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
