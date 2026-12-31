/**
 * Everyday combinations for working with a person's files and bringing them back:
 * choosing folders and Git branches/worktrees, letting agents, commands, helpers,
 * workflows, meetings, teams and automations change files of every kind, inspecting
 * differences, and bringing files back across hand edits, concurrent chats, versions,
 * "Go back", trash/restore and FLUJO restarts. Only the AI is played.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { folderAt, folderOf, folderTrouble, projectOf, type Folder } from '@/frontend/chat/setup/folders';
import { switchableBranches } from '@/frontend/chat/setup/projects';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { addStep, changeStep, makeStep, withValues } from '@/frontend/components/Agents/steps/stepEdits';
import { draftOf, inputOf } from '@/frontend/components/automations/form/automationDraft';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { BroughtBackFiles, EarlierFilesStatus, FileChanges } from '@/shared/types/earlierFiles';
import { countOfFiles, turnPartOf, withFiles } from '@/shared/utils/talkTurns';
import { whatStepDid } from '@/shared/utils/whatStepDid';
import { canonicalRealpath } from '@/utils/realpath';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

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

function bootToolSets(): void {
  flujo.part<typeof import('@/backend/execution/flow/ultracode/ultracodeTools')>(
    'backend/execution/flow/ultracode/ultracodeTools',
  ).registerUltracodeToolSets();
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  process.env.FLUJO_BASE_URL = flujo.address;
  installStandInDom(flujo.address);
  bootToolSets();
  flowService.forgetFlows();
}

function encodeTool(server: string, tool: string): string {
  return flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  ).encodeToolName(server, tool);
}

async function goOn(match: string, said: Parameters<typeof flujo.ai.goOn>[1] = 'Done.'): Promise<void> {
  try {
    await waitUntil(() => flujo.ai.isThinkingAbout(match), {
      waitingFor: `AI turn "${match}"`,
    });
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nRecent AI prompts: ${flujo.ai.told.slice(-2).map(t => t.slice(-220)).join(' || ')}`,
    );
  }
  await flujo.ai.goOn(match, said);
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
  bootToolSets();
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
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
  [
    'tricky files: empty, CRLF+BOM, UTF-16LE, PNG, PDF, executable, read-only file and read-only folder, symlink, .gitignore, hidden, umlauts/emoji/spaces/long path, and capital-letter rename across restart',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('tricky-files');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const emptyFile = path.join(dir, 'empty.txt');
      const bomCrlfFile = path.join(dir, 'bom-crlf.txt');
      const bomCrlfBytes = Buffer.from('\uFEFFZeile 1\r\nZeile 2\r\n', 'utf8');
      const utf16File = path.join(dir, 'utf16le.txt');
      const utf16Bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Grüße aus Köln!\r\n', 'utf16le')]);
      const pngFile = path.join(dir, 'bild.png');
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
        'base64',
      );
      const pdfFile = path.join(dir, 'vertrag.pdf');
      const pdfBytes = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n'), Buffer.from([0x00, 0xff, 0x80, 0xfe]), Buffer.from('\n%%EOF\n')]);
      const progFile = path.join(dir, 'run.sh');
      const progBytes = Buffer.from('#!/bin/sh\necho v1\n', 'utf8');
      const roFile = path.join(dir, 'locked.cfg');
      const roBytes = Buffer.from('readonly=1\n', 'utf8');
      const heldDir = path.join(dir, 'held-dir');
      const heldFile = path.join(heldDir, 'open.txt');
      const heldBytes = Buffer.from('before-hold\n', 'utf8');
      const gitignoreFile = path.join(dir, '.gitignore');
      const ignoredFile = path.join(dir, 'build.log');
      const hiddenFile = path.join(dir, '.env.local');
      const linkTarget1 = path.join(dir, 'target-v1.txt');
      const linkFile = path.join(dir, 'latest-link');
      const specialDir = path.join(dir, 'Übersicht 2026 🚀', 'a'.repeat(55), 'b'.repeat(55));
      const specialFile = path.join(specialDir, 'größe & maße ✨.txt');
      const specialBytes = Buffer.from('Original mit Ümläuten & Emoji 🎉\n', 'utf8');
      const lowerCaseFile = path.join(dir, 'notiz.txt');
      const upperCaseFile = path.join(dir, 'Notiz.txt');

      await fs.writeFile(emptyFile, '');
      await fs.writeFile(bomCrlfFile, bomCrlfBytes);
      await fs.writeFile(utf16File, utf16Bytes);
      await fs.writeFile(pngFile, pngBytes);
      await fs.writeFile(pdfFile, pdfBytes);
      await fs.writeFile(progFile, progBytes);
      await fs.chmod(progFile, 0o755);
      await fs.writeFile(roFile, roBytes);
      await fs.chmod(roFile, 0o444);
      await fs.mkdir(heldDir, { recursive: true });
      await fs.writeFile(heldFile, heldBytes);
      await fs.writeFile(gitignoreFile, '*.log\n', 'utf8');
      await fs.writeFile(ignoredFile, 'kept despite gitignore\n', 'utf8');
      await fs.writeFile(hiddenFile, 'SECRET=one\n', 'utf8');
      await fs.writeFile(linkTarget1, 'v1\n', 'utf8');
      await fs.symlink('target-v1.txt', linkFile);
      await fs.mkdir(specialDir, { recursive: true });
      await fs.writeFile(specialFile, specialBytes);
      await fs.writeFile(lowerCaseFile, 'klein geschrieben\n', 'utf8');

      const chatId = nextId('tricky-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'tr1',
        text: 'transform all tricky files',
        when: 'now',
        setup: filesSetup(folder),
      });
      await flujo.ai.goOn('transform all tricky files', [
        { name: encodeTool('filesystem', 'read_file'), args: { path: 'bild.png' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'empty.txt', content: 'not empty now\n' } },
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'bom-crlf.txt', edits: [{ oldText: 'Zeile 2', newText: 'Zeile Zwei' }] } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'utf16le.txt', content: 'overwritten ascii\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'bild.png', content: 'corrupted-not-png' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'build.log', content: 'changed ignored log\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: '.env.local', content: 'SECRET=two\n' } },
        {
          name: encodeTool('filesystem', 'write_file'),
          args: { path: path.relative(dir, specialFile), content: 'Verändert!\n' },
        },
        {
          name: encodeTool('filesystem', 'write_file'),
          args: { path: 'held-dir/open.txt', content: 'changed-while-free\n' },
        },
        {
          name: encodeTool('bash', 'run'),
          args: {
            shell: 'bash',
            command: [
              'rm -f vertrag.pdf',
              'printf "#!/bin/sh\\necho v2\\n" > run.sh && chmod 644 run.sh',
              'chmod 644 locked.cfg && printf "readonly=2\\n" > locked.cfg && chmod 444 locked.cfg',
              'mkdir -p ro-out && printf "generated\\n" > ro-out/gen.txt && chmod 444 ro-out/gen.txt && chmod 555 ro-out',
              'ln -sfn target-v2.txt latest-link',
              'mv notiz.txt Notiz.txt',
            ].join(' && '),
          },
        },
      ]);
      await flujo.ai.goOn('transform all tricky files', 'Transformed everything.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const changed = await chatService.getChangedFiles(chatId);
      const pngEntry = changed.files.find(f => f.path === pngFile);
      expect(pngEntry?.added).toBeUndefined();
      expect((await chatService.getStepsOfFile(chatId, pngFile))[0]?.noLines).toBe('binary');
      expect((await chatService.getStepsOfFile(chatId, pdfFile))[0]?.noLines).toBe('binary');
      expect(
        (await chatService.getStepsOfFile(chatId, utf16File))[0]?.lines.some(l => l.text.includes('Grüße aus Köln!')),
      ).toBe(true);
      expect(changed.files.some(f => f.path === ignoredFile)).toBe(true);
      expect(changed.files.some(f => f.path === hiddenFile)).toBe(true);
      expect(changed.files.some(f => f.path === specialFile)).toBe(true);

      const roOutDir = path.join(dir, 'ro-out');
      const roOutFile = path.join(roOutDir, 'gen.txt');
      const readOnlyFolder = process.platform === 'win32' ? 0o444 : 0o555;
      expect((await fs.stat(roOutDir)).mode & 0o777).toBe(readOnlyFolder);
      expect((await fs.stat(roOutFile)).mode & 0o777).toBe(0o444);

      await restartFlujo();

      if (process.platform !== 'win32') await fs.chmod(heldDir, 0o555);
      try {
        const allPaths = (await chatService.getChangedFiles(chatId)).files.map(f => f.path);
        const undo = await chatService.bringFilesBack(chatId, allPaths);
        const byPath = Object.fromEntries(undo.files.map(f => [f.path, f.outcome]));
        if (process.platform !== 'win32') {
          expect(byPath[heldFile]).toBe('held');
          await fs.chmod(heldDir, 0o755);
          const retryHeld = await chatService.bringFilesBack(chatId, [heldFile]);
          expect(retryHeld.files.map(f => f.outcome)).toEqual(['back']);
        }
        for (const [p, outcome] of Object.entries(byPath)) {
          if (p !== heldFile) expect(outcome).toBe('back');
        }

        expect((await fs.readFile(emptyFile)).length).toBe(0);
        expect(Buffer.compare(await fs.readFile(bomCrlfFile), bomCrlfBytes)).toBe(0);
        expect(Buffer.compare(await fs.readFile(utf16File), utf16Bytes)).toBe(0);
        expect(Buffer.compare(await fs.readFile(pngFile), pngBytes)).toBe(0);
        expect(Buffer.compare(await fs.readFile(pdfFile), pdfBytes)).toBe(0);
        expect(Buffer.compare(await fs.readFile(progFile), progBytes)).toBe(0);
        if (process.platform !== 'win32') expect((await fs.stat(progFile)).mode & 0o111).not.toBe(0);
        expect(Buffer.compare(await fs.readFile(roFile), roBytes)).toBe(0);
        expect((await fs.stat(roFile)).mode & 0o777).toBe(0o444);
        expect(Buffer.compare(await fs.readFile(heldFile), heldBytes)).toBe(0);
        await expect(fs.stat(roOutFile)).rejects.toThrow();
        await expect(fs.stat(roOutDir)).rejects.toThrow();
        expect(await fs.readFile(ignoredFile, 'utf8')).toBe('kept despite gitignore\n');
        expect(await fs.readFile(hiddenFile, 'utf8')).toBe('SECRET=one\n');
        expect(await fs.readlink(linkFile)).toBe('target-v1.txt');
        expect(Buffer.compare(await fs.readFile(specialFile), specialBytes)).toBe(0);
        expect(await fs.readFile(lowerCaseFile, 'utf8')).toBe('klein geschrieben\n');
        if (lowerCaseFile.toLowerCase() !== upperCaseFile.toLowerCase() || process.platform === 'linux') {
          await expect(fs.lstat(upperCaseFile)).rejects.toThrow();
        }

        const redo = await chatService.bringFilesBack(chatId, undefined, [undo.id]);
        expect(redo.files.every(r => r.outcome === 'back')).toBe(true);
        expect(await fs.readFile(roOutFile, 'utf8')).toBe('generated\n');
        expect((await fs.stat(roOutFile)).mode & 0o777).toBe(0o444);
        expect((await fs.stat(roOutDir)).mode & 0o777).toBe(readOnlyFolder);

        const undoAgain = await chatService.bringFilesBack(
          chatId,
          (await chatService.getChangedFiles(chatId)).files.map(f => f.path),
        );
        expect(undoAgain.files.every(r => r.outcome === 'back')).toBe(true);
        await expect(fs.stat(roOutDir)).rejects.toThrow();
      } finally {
        if (process.platform !== 'win32') await fs.chmod(heldDir, 0o755).catch(() => undefined);
      }
    },
  ],
  [
    'delegated work: execute_flow helper, ephemeral SubflowNode + multi-step agent, run_workflow script and helper, and automations with workFolder',
    async () => {
      const setup = createSetupServices();
      const otherDefault = await makeDir('other-default');
      await setup.changeProjects('add', { path: otherDefault });
      await setup.changeProjects('activate', { path: otherDefault });

      const dir = await makeDir('delegated-work');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);
      await setup.changeProjects('activate', { path: otherDefault });

      const PLAYED = { id: 'played', name: 'played' };
      const FS_APP = { server: 'filesystem', name: 'filesystem' };

      const helperFlow = newAgent('File Helper Flow', {
        name: 'HelperWriter',
        model: PLAYED,
        instructions: 'SPECIAL_EXECUTE_FLOW_HELPER_PROMPT',
        apps: [FS_APP],
      });
      expect((await flowService.addFlow(helperFlow)).success).toBe(true);

      const execChat = nextId('exec-flow-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(execChat, {
        clientId: 'ef1',
        text: 'ask saved helper via execute_flow',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: 'flujo' }, { server: 'filesystem' }],
          level: 'never',
          folder,
        },
      });
      await goOn('ask saved helper via execute_flow', [
        {
          name: encodeTool('flujo', 'execute_flow'),
          args: { flow: helperFlow.id, input: 'write delegated file now' },
        },
      ]);
      await goOn('SPECIAL_EXECUTE_FLOW_HELPER_PROMPT', [
        {
          name: encodeTool('filesystem', 'write_file'),
          args: { path: 'from-execute-flow.txt', content: 'written by execute_flow\n' },
        },
      ]);
      await goOn('SPECIAL_EXECUTE_FLOW_HELPER_PROMPT', 'Helper wrote file.');
      await goOn('ask saved helper via execute_flow', 'Delegation finished.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const execFile = path.join(dir, 'from-execute-flow.txt');
      expect(await fs.readFile(execFile, 'utf8')).toBe('written by execute_flow\n');
      const execChanges = await chatService.getChangedFiles(execChat);
      expect(execChanges.files.map(f => f.path)).toContain(execFile);
      await chatService.bringFilesBack(execChat, [execFile]);
      await expect(fs.stat(execFile)).rejects.toThrow();

      const subChild = newAgent('Ephemeral Subflow Writer', {
        name: 'SubWriter',
        model: PLAYED,
        instructions: 'SPECIAL_SUBFLOW_CHILD_PROMPT',
        apps: [FS_APP],
      });
      expect((await flowService.addFlow(subChild)).success).toBe(true);

      let pipeline = newAgent('Two Step Pipeline', {
        name: 'Drafting',
        model: PLAYED,
        instructions: 'STEP_ONE_DRAFTING_PROMPT',
        apps: [FS_APP],
      });
      const firstProcId = pipeline.nodes.find(n => n.data.type === 'process')!.id;
      pipeline = changeStep(pipeline, firstProcId, d => withValues(d, { nameIsCustom: true }));
      const subStep = makeStep('subflow', {
        label: 'Substep',
        properties: {
          subflowId: subChild.id,
          inputMode: 'last-output',
          outputMode: 'final-only',
          persistConversation: false,
        },
      });
      pipeline = addStep(pipeline, subStep);
      const secondProc = makeStep('process', {
        label: 'Polishing',
        properties: {
          boundModel: PLAYED.id,
          modelName: PLAYED.name,
          nameIsCustom: true,
          promptTemplate: 'STEP_TWO_POLISHING_PROMPT',
        },
      });
      pipeline = addStep(pipeline, secondProc);
      pipeline = (await import('@/frontend/components/Agents/steps/stepEdits')).addApp(pipeline, secondProc.id, FS_APP);
      expect((await flowService.addFlow(pipeline)).success).toBe(true);

      const pipeChat = nextId('pipeline-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(pipeChat, {
        clientId: 'pp1',
        text: 'build report across steps',
        when: 'now',
        setup: {
          answerer: { kind: 'agent', id: pipeline.id, name: pipeline.name },
          apps: [],
          level: 'never',
          folder,
        },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('STEP_ONE_DRAFTING_PROMPT'), {
        waitingFor: 'Drafting step prompt',
      });
      const draftingHeard = flujo.ai.told.findLast(t => t.includes('STEP_ONE_DRAFTING_PROMPT'))!;
      const toSubstep = /handoff_to_[a-z0-9_]*substep[a-z0-9_]*/i.exec(draftingHeard)?.[0];
      expect(toSubstep).toBeTruthy();
      await goOn('STEP_ONE_DRAFTING_PROMPT', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'report.md', content: '# Draft\n' } },
      ]);
      await goOn('STEP_ONE_DRAFTING_PROMPT', [{ name: toSubstep!, args: {} }]);
      await goOn('SPECIAL_SUBFLOW_CHILD_PROMPT', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'subflow-note.txt', content: 'from ephemeral subflow\n' } },
      ]);
      await goOn('SPECIAL_SUBFLOW_CHILD_PROMPT', 'Subflow note written.');
      await waitUntil(() => flujo.ai.isThinkingAbout('STEP_TWO_POLISHING_PROMPT'), {
        waitingFor: 'Polishing step prompt',
      });
      const polishingHeard = flujo.ai.told.findLast(t => t.includes('STEP_TWO_POLISHING_PROMPT'))!;
      const toFinish = /handoff_to_[a-z0-9_]*finish[a-z0-9_]*/i.exec(polishingHeard)?.[0];
      await goOn('STEP_TWO_POLISHING_PROMPT', [
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'report.md', edits: [{ oldText: '# Draft', newText: '# Final Report' }] } },
      ]);
      await goOn('STEP_TWO_POLISHING_PROMPT', toFinish ? [{ name: toFinish, args: {} }] : 'Polished.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const reportFile = path.join(dir, 'report.md');
      const subflowFile = path.join(dir, 'subflow-note.txt');
      expect(await fs.readFile(reportFile, 'utf8')).toBe('# Final Report\n');
      expect(await fs.readFile(subflowFile, 'utf8')).toBe('from ephemeral subflow\n');
      const pipeFiles = await chatService.getChangedFiles(pipeChat);
      expect(pipeFiles.files.map(f => f.path).sort()).toEqual([reportFile, subflowFile].sort());
      const reportSteps = await chatService.getStepsOfFile(pipeChat, reportFile);
      expect(reportSteps.map(s => s.node)).toEqual(['Polishing', 'Drafting']);
      await chatService.bringFilesBack(pipeChat, [reportFile, subflowFile]);
      await expect(fs.stat(reportFile)).rejects.toThrow();
      await expect(fs.stat(subflowFile)).rejects.toThrow();

      const wfChat = nextId('workflow-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(wfChat, {
        clientId: 'wf1',
        text: 'ultracode parallel files',
        when: 'now',
        setup: filesSetup(folder),
      });
      const wfScript = [
        "export const meta = { name: 'Write two files', description: 'Script + helper', phases: [{ title: 'Write' }] };",
        "await tools.filesystem.write_file({ path: 'wf-script.txt', content: 'by script\\n' });",
        "const answer = await agent('SPECIAL_WF_AGENT_PROMPT', { label: 'WfWriter' });",
        "return 'WF_RESULT_TOKEN:' + answer;",
      ].join('\n');
      await goOn('ultracode parallel files', [
        { name: 'run_workflow', args: { script: wfScript } },
      ]);
      await goOn('ultracode parallel files', 'Started workflow.');
      await goOn('SPECIAL_WF_AGENT_PROMPT', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'wf-agent.txt', content: 'by wf helper\n' } },
      ]);
      await goOn('SPECIAL_WF_AGENT_PROMPT', 'helper-ok');
      await goOn('WF_RESULT_TOKEN:helper-ok', 'Workflow finished.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const wfScriptFile = path.join(dir, 'wf-script.txt');
      const wfAgentFile = path.join(dir, 'wf-agent.txt');
      expect(await fs.readFile(wfScriptFile, 'utf8')).toBe('by script\n');
      expect(await fs.readFile(wfAgentFile, 'utf8')).toBe('by wf helper\n');
      const wfChanged = await chatService.getChangedFiles(wfChat);
      expect(wfChanged.files.map(f => f.path)).toEqual(expect.arrayContaining([wfScriptFile, wfAgentFile]));
      await chatService.bringFilesBack(wfChat, [wfScriptFile, wfAgentFile]);
      await expect(fs.stat(wfScriptFile)).rejects.toThrow();
      await expect(fs.stat(wfAgentFile)).rejects.toThrow();

      const autoDir = await makeDir('automation-folder');
      await setup.changeProjects('add', { path: autoDir });
      await setup.changeProjects('activate', { path: otherDefault });

      const autoAgent = newAgent('Nightly File Writer', {
        name: 'AutoWriter',
        model: PLAYED,
        instructions: 'SPECIAL_AUTOMATION_WRITER_PROMPT',
        apps: [FS_APP],
      });
      expect((await flowService.addFlow(autoAgent)).success).toBe(true);

      const scheduler = () =>
        flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
      await scheduler().start();
      try {
        const silentAuto = await plannedExecutionsService.create(
          inputOf(
            { ...draftOf(), flowId: autoAgent.id, workFolder: autoDir, prompt: 'run silent auto', tell: 'never' },
            'Silent Folder Auto',
          ),
        );
        expect(silentAuto.success).toBe(true);
        flujo.ai.thinks = true;
        expect((await plannedExecutionsService.runNow(silentAuto.execution!.id)).success).toBe(true);
        await goOn('run silent auto', [
          { name: encodeTool('filesystem', 'write_file'), args: { path: 'silent-auto.txt', content: 'from ephemeral auto\n' } },
        ]);
        await goOn('run silent auto', 'Silent done.');

        const keptAuto = await plannedExecutionsService.create(
          inputOf(
            { ...draftOf(), flowId: autoAgent.id, workFolder: autoDir, prompt: 'run kept auto', tell: 'always' },
            'Kept Folder Auto',
          ),
        );
        expect(keptAuto.success).toBe(true);
        expect((await plannedExecutionsService.runNow(keptAuto.execution!.id)).success).toBe(true);
        await goOn('run kept auto', [
          { name: encodeTool('filesystem', 'write_file'), args: { path: 'kept-auto.txt', content: 'from kept auto\n' } },
        ]);
        await goOn('run kept auto', 'Kept done.');
        flujo.ai.thinks = false;

        await waitUntil(
          async () => {
            const runs = await plannedExecutionsService.loadRuns(keptAuto.execution!.id);
            return Boolean(runs?.runs.some(r => r.status === 'completed' && r.conversationId));
          },
          { waitingFor: 'kept automation run to complete' },
        );
        await flujo.rest();

        expect(await fs.readFile(path.join(autoDir, 'silent-auto.txt'), 'utf8')).toBe('from ephemeral auto\n');
        const keptFile = path.join(autoDir, 'kept-auto.txt');
        expect(await fs.readFile(keptFile, 'utf8')).toBe('from kept auto\n');
        const autoConvId = (await plannedExecutionsService.loadRuns(keptAuto.execution!.id))!.runs.find(r => r.conversationId)!.conversationId!;
        expect((await chatService.getChangedFiles(autoConvId)).files.map(f => f.path)).toContain(keptFile);
        await chatService.bringFilesBack(autoConvId, [keptFile]);
        await expect(fs.stat(keptFile)).rejects.toThrow();
      } finally {
        await scheduler().rest(true);
      }
    },
  ],
  [
    'meetings and second opinion: meeting participants and askAnotherAi write in the chat folder, list changed files in the chat above, and bring them back',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('meeting-files');
      const agendaFile = path.join(dir, 'agenda.txt');
      await fs.writeFile(agendaFile, '1. Budget\n', 'utf8');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const PLAYED = { id: 'played', name: 'played' };
      const FS_APP = { server: 'filesystem', name: 'filesystem' };

      const faraAgent = newAgent('Fara Writer', {
        name: 'FaraStep',
        model: PLAYED,
        instructions: 'SPECIAL_MEETING_FARA_PROMPT',
        apps: [FS_APP],
      });
      const benAgent = newAgent('Ben Editor', {
        name: 'BenStep',
        model: PLAYED,
        instructions: 'SPECIAL_MEETING_BEN_PROMPT',
        apps: [FS_APP],
      });
      expect((await flowService.addFlow(faraAgent)).success).toBe(true);
      expect((await flowService.addFlow(benAgent)).success).toBe(true);

      const meetingChat = nextId('meeting-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(meetingChat, {
        clientId: 'mt1',
        text: 'draft minutes and update agenda',
        when: 'now',
        setup: {
          answerer: { kind: 'meeting', id: 'meeting', name: '' },
          apps: [],
          level: 'never',
          folder,
          meeting: {
            participants: [
              { id: 'fara', name: 'Fara', flowId: faraAgent.id },
              { id: 'ben', name: 'Ben', flowId: benAgent.id },
            ],
            policy: { maxRounds: 1, concurrencyLimit: 1 },
          },
        },
      });

      await goOn('SPECIAL_MEETING_FARA_PROMPT', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'minutes.txt', content: 'Minutes by Fara\n' } },
      ]);
      await goOn('SPECIAL_MEETING_FARA_PROMPT', 'Fara wrote minutes.');
      await goOn('SPECIAL_MEETING_BEN_PROMPT', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'agenda.txt', content: '1. Budget\n2. Release\n' } },
      ]);
      await goOn('SPECIAL_MEETING_BEN_PROMPT', 'Ben updated agenda.');
      flujo.ai.thinks = false;
      await waitUntil(async () => (await open(meetingChat)).run === undefined, {
        waitingFor: 'meeting round to finish',
      });
      await flujo.rest();

      const minutesFile = path.join(dir, 'minutes.txt');
      expect(await fs.readFile(minutesFile, 'utf8')).toBe('Minutes by Fara\n');
      expect(await fs.readFile(agendaFile, 'utf8')).toBe('1. Budget\n2. Release\n');

      const meetingChanges = await chatService.getChangedFiles(meetingChat);
      expect(meetingChanges.files.map(f => f.path).sort()).toEqual([agendaFile, minutesFile].sort());
      const undoMeeting = await chatService.bringFilesBack(meetingChat, [agendaFile, minutesFile]);
      expect(undoMeeting.files.every(f => f.outcome === 'back')).toBe(true);
      await expect(fs.stat(minutesFile)).rejects.toThrow();
      expect(await fs.readFile(agendaFile, 'utf8')).toBe('1. Budget\n');

      const criticAgent = newAgent('Second Opinion Critic', {
        name: 'CriticStep',
        model: PLAYED,
        instructions: 'SPECIAL_SECOND_OPINION_PROMPT',
        apps: [FS_APP],
      });
      expect((await flowService.addFlow(criticAgent)).success).toBe(true);

      const consultChat = nextId('consult-chat');
      await flujo.api().sendMessage(consultChat, {
        clientId: 'cs1',
        text: 'initial note',
        when: 'now',
        setup: filesSetup(folder),
      });
      await flujo.rest();
      const lastMsgId = (await open(consultChat)).messages.at(-1)!.id;

      flujo.ai.thinks = true;
      await flujo.api().askAnotherAi(consultChat, lastMsgId, {
        answerers: [{ kind: 'agent', id: criticAgent.id, name: criticAgent.name }],
        question: 'Add review checklist file',
      });
      await goOn('SPECIAL_SECOND_OPINION_PROMPT', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'review-notes.txt', content: 'Checked by critic\n' } },
      ]);
      await waitUntil(
        async () => (await flujo.api().needsYou()).matters.some(m => m.kind === 'approval'),
        { waitingFor: 'second opinion file-write approval' },
      );
      const approval = (await flujo.api().needsYou()).matters.find(m => m.kind === 'approval')!;
      await flujo.api().answerMatter(approval.id, { action: 'approve' });
      await goOn('SPECIAL_SECOND_OPINION_PROMPT', 'Added review checklist.');
      flujo.ai.thinks = false;
      await waitUntil(
        async () => (await flujo.api().secondOpinions(consultChat)).some(o => o.state === 'answered'),
        { waitingFor: 'second opinion to finish' },
      );
      await flujo.rest();

      const reviewFile = path.join(dir, 'review-notes.txt');
      expect(await fs.readFile(reviewFile, 'utf8')).toBe('Checked by critic\n');
      const consultChanges = await chatService.getChangedFiles(consultChat);
      expect(consultChanges.files.map(f => f.path)).toContain(reviewFile);
      await chatService.bringFilesBack(consultChat, [reviewFile]);
      await expect(fs.stat(reviewFile)).rejects.toThrow();
    },
  ],
  [
    'answer again, message versions, and go back: AnswerAgainFiles undo/redo, cross-version revert, OPTIONS_CHANGED guard, partial held-file retry with putFilesBack, files-only/chat-only, and undoGoBack across restart',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('versions-and-goback');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const againChat = nextId('again-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(againChat, {
        clientId: 'ag1',
        text: 'draft first answer',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('draft first answer', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'first-try.txt', content: 'attempt 1\n' } },
      ]);
      await goOn('draft first answer', 'First try done.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const firstUserMsg = (await open(againChat)).messages.find(m => m.role === 'user')!;
      const againVersion = await flujo.api().correctMessage(againChat, firstUserMsg.id, randomUUID(), true);
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(againVersion, {
        clientId: 'ag2',
        text: 'draft first answer',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('draft first answer', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'second-try.txt', content: 'attempt 2\n' } },
      ]);
      await goOn('draft first answer', 'Second try done.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const firstTryFile = path.join(dir, 'first-try.txt');
      const secondTryFile = path.join(dir, 'second-try.txt');
      expect(await fs.readFile(firstTryFile, 'utf8')).toBe('attempt 1\n');
      expect(await fs.readFile(secondTryFile, 'utf8')).toBe('attempt 2\n');

      const againMessages = (await open(againVersion)).messages;
      const earlierOffered = againMessages.flatMap(m => m.answerAgainFiles ?? []);
      expect(earlierOffered.some(f => f.file === firstTryFile && typeof f.call === 'number')).toBe(true);

      const earlierCalls = [...new Set(earlierOffered.flatMap(f => (f.call !== undefined ? [f.call] : [])))];
      const undoneAgain = await chatService.bringFilesBack(againVersion, undefined, earlierCalls);
      await expect(fs.stat(firstTryFile)).rejects.toThrow();
      expect(await fs.readFile(secondTryFile, 'utf8')).toBe('attempt 2\n');

      await restartFlujo();
      await chatService.bringFilesBack(againVersion, undefined, [undoneAgain.id]);
      expect(await fs.readFile(firstTryFile, 'utf8')).toBe('attempt 1\n');

      const heldADir = path.join(dir, 'held-a');
      const heldBDir = path.join(dir, 'held-b');
      const heldAFile = path.join(heldADir, 'a.txt');
      const heldBFile = path.join(heldBDir, 'b.txt');
      const baseFile = path.join(dir, 'base.txt');
      const extraFile = path.join(dir, 'extra-v2.txt');
      await fs.mkdir(heldADir, { recursive: true });
      await fs.mkdir(heldBDir, { recursive: true });
      await fs.writeFile(heldAFile, 'mine-a\n', 'utf8');
      await fs.writeFile(heldBFile, 'mine-b\n', 'utf8');

      const gbChat = nextId('goback-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(gbChat, {
        clientId: 'gb1',
        text: 'turn one base file',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('turn one base file', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'base.txt', content: 'from-turn-1\n' } },
      ]);
      await goOn('turn one base file', 'Turn 1 done.');

      await flujo.api().sendMessage(gbChat, {
        clientId: 'gb2',
        text: 'turn two overwrite a and b',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('turn two overwrite a and b', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'held-a/a.txt', content: 'agent-a\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'held-b/b.txt', content: 'agent-b\n' } },
      ]);
      await goOn('turn two overwrite a and b', 'Turn 2 done.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const gbMessages = (await open(gbChat)).messages;
      const turn2User = gbMessages.filter(m => m.role === 'user')[1]!;

      const v2Chat = await flujo.api().correctMessage(gbChat, turn2User.id, randomUUID());
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(v2Chat, {
        clientId: 'gb2-v2',
        text: 'turn two edited version',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('turn two edited version', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'extra-v2.txt', content: 'from-v2\n' } },
      ]);
      await goOn('turn two edited version', 'Turn 2 v2 done.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const v2Messages = (await open(v2Chat)).messages.filter(m => m.role === 'user');
      const turn1User = v2Messages[0]!;
      const v2Turn2User = v2Messages[1]!;
      const allV2Changed = await chatService.getChangedFiles(v2Chat);
      expect(allV2Changed.files.map(f => f.path)).toEqual(
        expect.arrayContaining([baseFile, heldAFile, heldBFile, extraFile]),
      );

      const previewTurn2Only = await flujo.api().previewGoBack(v2Chat, v2Turn2User.id);
      expect(previewTurn2Only.files.map(f => f.path)).toEqual([extraFile]);

      const preview1 = await flujo.api().previewGoBack(v2Chat, turn1User.id);
      expect(preview1.files.map(f => f.path).sort()).toEqual([baseFile, extraFile, heldAFile, heldBFile].sort());
      const diffA = await chatService.previewRevertOfFile(v2Chat, turn1User.id, heldAFile);
      expect(diffA.lines.some(l => l.kind === 'removed' && l.text.includes('mine-a'))).toBe(true);
      expect(diffA.lines.some(l => l.kind === 'added' && l.text.includes('agent-a'))).toBe(true);

      await fs.writeFile(extraFile, 'tampered-after-preview\n', 'utf8');
      await expect(
        flujo.api().goBack(v2Chat, turn1User.id, preview1.previewId, 'chat-and-files', randomUUID()),
      ).rejects.toThrow();
      await fs.writeFile(extraFile, 'from-v2\n', 'utf8');

      if (process.platform !== 'win32') {
        await fs.chmod(heldADir, 0o555);
        await fs.chmod(heldBDir, 0o555);
      }
      try {
        const preview2 = await flujo.api().previewGoBack(v2Chat, turn1User.id);
        const opId = randomUUID();
        const left1 = await flujo.api().goBack(v2Chat, turn1User.id, preview2.previewId, 'chat-and-files', opId);
        await expect(fs.stat(extraFile)).rejects.toThrow();
        await expect(fs.stat(baseFile)).rejects.toThrow();
        expect((await open(v2Chat)).messages.filter(m => m.role === 'user').length).toBe(0);

        if (process.platform !== 'win32') {
          expect([...left1].sort()).toEqual(['held-a/a.txt', 'held-b/b.txt']);
          await fs.chmod(heldADir, 0o755);
          const left2 = await flujo.api().putFilesBack(v2Chat, opId, ['held-a/a.txt']);
          expect(await fs.readFile(heldAFile, 'utf8')).toBe('mine-a\n');
          expect(left2).toEqual(['held-b/b.txt']);

          await fs.chmod(heldBDir, 0o755);
          const left3 = await flujo.api().putFilesBack(v2Chat, opId, ['held-b/b.txt']);
          expect(await fs.readFile(heldBFile, 'utf8')).toBe('mine-b\n');
          expect(left3).toEqual([]);

          const idempotent = await flujo.api().goBack(v2Chat, turn1User.id, preview2.previewId, 'chat-and-files', opId);
          expect(idempotent).toEqual([]);
        }

        const undoneLeft = await flujo.api().undoGoBack(v2Chat, opId);
        expect(undoneLeft).toEqual([]);
        expect((await open(v2Chat)).messages.filter(m => m.role === 'user').length).toBe(2);
        expect(await fs.readFile(baseFile, 'utf8')).toBe('from-turn-1\n');
        expect(await fs.readFile(heldAFile, 'utf8')).toBe('agent-a\n');
        expect(await fs.readFile(heldBFile, 'utf8')).toBe('agent-b\n');
        expect(await fs.readFile(extraFile, 'utf8')).toBe('from-v2\n');

        const previewFilesOnly = await flujo.api().previewGoBack(v2Chat, turn1User.id);
        const filesOnlyOp = randomUUID();
        await flujo.api().goBack(v2Chat, turn1User.id, previewFilesOnly.previewId, 'files-only', filesOnlyOp);
        expect((await open(v2Chat)).messages.filter(m => m.role === 'user').length).toBe(2);
        expect(await fs.readFile(heldAFile, 'utf8')).toBe('mine-a\n');
        await flujo.api().undoGoBack(v2Chat, filesOnlyOp);
        expect(await fs.readFile(heldAFile, 'utf8')).toBe('agent-a\n');

        const previewChatOnly = await flujo.api().previewGoBack(v2Chat, v2Turn2User.id);
        const chatOnlyOp = randomUUID();
        await flujo.api().goBack(v2Chat, v2Turn2User.id, previewChatOnly.previewId, 'chat-only', chatOnlyOp);
        expect((await open(v2Chat)).messages.filter(m => m.role === 'user').length).toBe(1);
        expect(await fs.readFile(heldAFile, 'utf8')).toBe('agent-a\n');
        expect(await fs.readFile(extraFile, 'utf8')).toBe('from-v2\n');
      } finally {
        if (process.platform !== 'win32') {
          await fs.chmod(heldADir, 0o755).catch(() => undefined);
          await fs.chmod(heldBDir, 0o755).catch(() => undefined);
        }
      }
    },
  ],
  [
    'chat and folder lifecycle, 200 MB file, 50,000-file folder, missing folder on disk, and Settings earlier file states / apart / cleanup',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('lifecycle-and-scale');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const hugeFile = path.join(dir, 'movie-200mb.bin');
      const hugeSize = 200 * 1024 * 1024;
      const headMagic = Buffer.from('FLUJO-200MB-HEAD-MAGIC');
      const tailMagic = Buffer.from('FLUJO-200MB-TAIL-MAGIC');
      const fh = await fs.open(hugeFile, 'w');
      try {
        await fh.truncate(hugeSize);
        await fh.write(headMagic, 0, headMagic.length, 0);
        await fh.write(tailMagic, 0, tailMagic.length, hugeSize - tailMagic.length);
      } finally {
        await fh.close();
      }

      const manyRoot = path.join(dir, 'fifty-thousand');
      await fs.mkdir(manyRoot, { recursive: true });
      for (let bucket = 0; bucket < 50; bucket += 1) {
        const sub = path.join(manyRoot, `b-${bucket}`);
        await fs.mkdir(sub, { recursive: true });
        await Promise.all(Array.from({ length: 1_000 }, (_unused, i) => fs.writeFile(path.join(sub, `f-${i}.txt`), 'x')));
      }

      const lifeChat = nextId('life-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(lifeChat, {
        clientId: 'lf1',
        text: 'work in big folder and delete 200mb file',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('work in big folder and delete 200mb file', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'life-1.txt', content: 'from original chat\n' } },
        { name: encodeTool('filesystem', 'delete'), args: { path: 'movie-200mb.bin' } },
      ]);
      await goOn('work in big folder and delete 200mb file', 'Deleted 200MB file.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await expect(fs.stat(hugeFile)).rejects.toThrow();
      const hugeSteps = await chatService.getStepsOfFile(lifeChat, hugeFile);
      expect(hugeSteps[0]?.noLines).toBe('large');

      await flujo.api().renameChat(lifeChat, 'Renamed Project Work');
      const lastMsg = (await open(lifeChat)).messages.at(-1)!;
      const branchedChat = await flujo.api().branchChat(lifeChat, lastMsg.id, randomUUID());
      expect((await open(branchedChat)).setup.folder?.path).toBe(dir);

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(branchedChat, {
        clientId: 'br1',
        text: 'continue in branched chat',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('continue in branched chat', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'life-branch.txt', content: 'from branch\n' } },
      ]);
      await goOn('continue in branched chat', 'Branched file written.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const life1File = path.join(dir, 'life-1.txt');
      const branchFile = path.join(dir, 'life-branch.txt');
      expect((await chatService.getChangedFiles(branchedChat)).files.map(f => f.path)).toEqual([branchFile]);

      await flujo.api().deleteChats([lifeChat]);
      await restartFlujo();
      await flujo.api().restoreChats([lifeChat]);

      expect((await open(lifeChat)).setup.folder?.path).toBe(dir);
      const restoredHuge = await chatService.bringFilesBack(lifeChat, [hugeFile, life1File]);
      expect(restoredHuge.files.every(f => f.outcome === 'back')).toBe(true);
      await expect(fs.stat(life1File)).rejects.toThrow();
      expect((await fs.stat(hugeFile)).size).toBe(hugeSize);
      const checkFh = await fs.open(hugeFile, 'r');
      try {
        const readHead = Buffer.alloc(headMagic.length);
        const readTail = Buffer.alloc(tailMagic.length);
        await checkFh.read(readHead, 0, headMagic.length, 0);
        await checkFh.read(readTail, 0, tailMagic.length, hugeSize - tailMagic.length);
        expect(Buffer.compare(readHead, headMagic)).toBe(0);
        expect(Buffer.compare(readTail, tailMagic)).toBe(0);
      } finally {
        await checkFh.close();
      }
      expect(await fs.readFile(branchFile, 'utf8')).toBe('from branch\n');

      const movingDir = await makeDir('moving-drive');
      const movingAdded = await setup.changeProjects('add', { path: movingDir });
      const movingFolder = folderOf(projectOf(movingAdded.projects, movingDir)!);
      const movingChat = nextId('moving-chat');
      await flujo.api().sendMessage(movingChat, {
        clientId: 'mv1',
        text: 'hello before drive goes away',
        when: 'now',
        setup: filesSetup(movingFolder),
      });
      await flujo.rest();

      const movedAwayDir = `${movingDir}-gone`;
      await fs.rename(movingDir, movedAwayDir);
      expect((await setup.folderState(movingDir)).missing).toBe(true);
      const projectsNow = await setup.projects();
      const missingProj = projectOf(projectsNow, movingDir)!;
      expect(missingProj.missing).toBe(true);
      expect(folderTrouble(missingProj)).toBe('chat.setup.folderMissing');

      await fs.rename(movedAwayDir, movingDir);
      expect((await setup.folderState(movingDir)).missing).toBe(false);
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(movingChat, {
        clientId: 'mv2',
        text: 'write after drive returns',
        when: 'now',
        setup: filesSetup(movingFolder),
      });
      await goOn('write after drive returns', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'back-online.txt', content: 'drive returned\n' } },
      ]);
      await goOn('write after drive returns', 'Wrote after return.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect(await fs.readFile(path.join(movingDir, 'back-online.txt'), 'utf8')).toBe('drive returned\n');

      const apartFile = path.join(dir, 'outside-tool.txt');
      await fs.writeFile(apartFile, 'before outside call\n', 'utf8');
      const mcp = flujo.part<typeof import('@/backend/services/mcp')>('backend/services/mcp').mcpService;
      const apartRes = await mcp.callTool('filesystem', 'write_file', {
        path: apartFile,
        content: 'changed outside any chat\n',
      });
      expect(apartRes.success).toBe(true);

      const apartList = await (await fetch('/api/snapshots?apart')).json() as FileChanges;
      expect(apartList.files.some(f => f.path === apartFile)).toBe(true);

      const apartUndone = await (
        await fetch('/api/snapshots', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bringBack: [apartFile] }),
        })
      ).json() as BroughtBackFiles;
      expect(apartUndone.files.map(f => f.outcome)).toEqual(['back']);
      expect(await fs.readFile(apartFile, 'utf8')).toBe('before outside call\n');

      const apartAfterUndo = await (await fetch('/api/snapshots?apart')).json() as FileChanges;
      expect(apartAfterUndo.asBefore.some(f => f.path === apartFile && f.back === apartUndone.id)).toBe(true);

      await fetch('/api/snapshots', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redo: apartUndone.id }),
      });
      expect(await fs.readFile(apartFile, 'utf8')).toBe('changed outside any chat\n');

      const statusBefore = await (await fetch('/api/snapshots')).json() as EarlierFilesStatus;
      expect(statusBefore.count).toBeGreaterThan(0);

      const autoReset = await fetch('/api/snapshots', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ automatic: true }),
      });
      expect(autoReset.status).toBe(200);

      const cleanupRes = await fetch('/api/snapshots/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete-all', confirmation: 'DELETE SNAPSHOTS' }),
      });
      expect(cleanupRes.status).toBe(200);
      const apartAfterCleanup = await (await fetch('/api/snapshots?apart')).json() as FileChanges;
      expect(apartAfterCleanup.files.find(f => f.path === apartFile)?.canComeBack).toBe(false);

      const snapshotsDir = flujo.part<typeof import('@/backend/services/earlierFiles/earlierFilesWorker')>(
        'backend/services/earlierFiles/earlierFilesWorker',
      ).earlierFilesFolder();
      await restartFlujo(async () => {
        await fs.rm(snapshotsDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      });
      const branchAfterStoreLost = await chatService.getChangedFiles(branchedChat);
      expect(branchAfterStoreLost.isForgotten).toBe(true);
    },
  ],
  [
    'everyday editing, reading, background commands, inspecting differences, fileUrl serving, and per-file, per-turn, and whole-chat undo and redo',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('everyday-edits');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const notesFile = path.join(dir, 'notes.txt');
      const untouchedFile = path.join(dir, 'private.txt');
      const toDeleteFile = path.join(dir, 'obsolete.txt');
      const bigTextFile = path.join(dir, 'big-log.txt');
      const notesInitial = 'line 1\nline 2\nline 3\n';
      const staleHash = createHash('sha256').update('stale-content').digest('hex');
      await fs.writeFile(notesFile, notesInitial, 'utf8');
      await fs.writeFile(untouchedFile, 'untouched secret\n', 'utf8');
      await fs.writeFile(toDeleteFile, 'remove me\n', 'utf8');
      await fs.writeFile(bigTextFile, 'entry line\n'.repeat(12_000), 'utf8');

      const chatId = nextId('edits-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'ed1',
        text: 'inspect and edit files in turn 1',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('inspect and edit files in turn 1', [
        { name: encodeTool('filesystem', 'list_dir'), args: { path: '.' } },
        { name: encodeTool('filesystem', 'dir_tree'), args: { path: '.', depth: 2 } },
        { name: encodeTool('filesystem', 'search'), args: { path: '.', content: 'line 2' } },
        { name: encodeTool('filesystem', 'read_file'), args: { path: 'notes.txt', from: 1, to: 2 } },
        { name: encodeTool('filesystem', 'read_file'), args: { path: 'big-log.txt' } },
        { name: encodeTool('filesystem', 'read_file'), args: { path: 'big-log.txt', pattern: 'entry line' } },
        {
          name: encodeTool('filesystem', 'edit_file'),
          args: { path: 'notes.txt', expectedHash: staleHash, edits: [{ oldText: 'line 2', newText: 'bad' }] },
        },
        { name: encodeTool('filesystem', 'create_directory'), args: { path: 'docs/archive' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'created.txt', content: 'hello\nworld\n' } },
        { name: encodeTool('filesystem', 'delete'), args: { path: 'obsolete.txt' } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('inspect and edit files in turn 1'), {
        waitingFor: 'turn 1 follow-up after reads',
      });
      const heardTools = flujo.ai.told.at(-1)!;
      expect(heardTools).toContain('line 2');
      expect(heardTools.toLowerCase()).toContain('hash');

      await goOn('inspect and edit files in turn 1', [
        {
          name: encodeTool('filesystem', 'write_file'),
          args: { path: 'notes.txt', mode: 'append', content: 'line 4\n' },
        },
        {
          name: encodeTool('filesystem', 'edit_file'),
          args: {
            path: 'created.txt',
            diff: '--- a/created.txt\n+++ b/created.txt\n@@ -1,2 +1,2 @@\n hello\n-world\n+universe\n',
          },
        },
      ]);
      await goOn('inspect and edit files in turn 1', [
        {
          name: encodeTool('filesystem', 'write_file'),
          args: { path: 'notes.txt', mode: 'insert', startLine: 2, content: 'inserted' },
        },
        { name: encodeTool('filesystem', 'move'), args: { source: 'created.txt', destination: 'docs/archive/moved.txt' } },
      ]);
      await goOn('inspect and edit files in turn 1', [
        {
          name: encodeTool('filesystem', 'write_file'),
          args: { path: 'notes.txt', mode: 'overwrite', startLine: 3, endLine: 3, content: 'line two' },
        },
      ]);
      await goOn('inspect and edit files in turn 1', [
        {
          name: encodeTool('filesystem', 'edit_file'),
          args: { path: 'notes.txt', edits: [{ oldText: 'line 3', newText: 'line three' }] },
        },
      ]);
      await goOn('inspect and edit files in turn 1', 'Turn 1 edits done.');

      await flujo.api().sendMessage(chatId, {
        clientId: 'ed2',
        text: 'run background script in turn 2',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('run background script in turn 2', [
        {
          name: encodeTool('bash', 'start'),
          args: { shell: 'bash', command: 'printf "bg-output\\n" > bg-made.txt' },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('run background script in turn 2'), {
        waitingFor: 'bash start result',
      });
      const sessionMatch = /(bash-\d+-[0-9a-f-]+)/.exec(flujo.ai.told.at(-1)!);
      expect(sessionMatch?.[1]).toBeTruthy();
      await goOn('run background script in turn 2', [
        { name: encodeTool('bash', 'wait'), args: { sessionId: sessionMatch![1], timeout: 30 } },
      ]);
      await goOn('run background script in turn 2', 'Background script finished.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const movedFile = path.join(dir, 'docs/archive/moved.txt');
      const bgFile = path.join(dir, 'bg-made.txt');
      const expectedNotes = 'line 1\ninserted\nline two\nline three\nline 4\n';
      expect(await fs.readFile(notesFile, 'utf8')).toBe(expectedNotes);
      expect(await fs.readFile(movedFile, 'utf8')).toBe('hello\nuniverse\n');
      expect(await fs.readFile(bgFile, 'utf8')).toBe('bg-output\n');
      await expect(fs.stat(toDeleteFile)).rejects.toThrow();

      const editParts = whatStepDid({
        app: 'filesystem',
        toolName: 'edit_file',
        arguments: JSON.stringify({ path: 'notes.txt', edits: [{ oldText: 'line 3', newText: 'line three' }] }),
        result: 'ok',
        failed: false,
      });
      expect(editParts.some(p => p.kind === 'lines' && p.lines.length > 0)).toBe(true);
      const bashParts = whatStepDid({
        app: 'bash',
        toolName: 'run',
        arguments: JSON.stringify({ command: 'echo hello' }),
        result: JSON.stringify({ content: [{ type: 'text', text: 'hello\n' }] }),
        failed: false,
      });
      expect(bashParts.some(p => p.kind === 'asked' && p.text.includes('echo hello'))).toBe(true);

      const servedChanged = await fetch(chatService.fileUrl(chatId, notesFile));
      expect(servedChanged.status).toBe(200);
      expect(await servedChanged.text()).toContain('line three');
      const servedUntouched = await fetch(chatService.fileUrl(chatId, untouchedFile));
      expect(servedUntouched.status).toBe(404);

      const opened = await open(chatId);
      const turn2Part = turnPartOf(opened.messages);
      expect(countOfFiles(turn2Part.files)).toBeGreaterThanOrEqual(1);
      const allTurnFiles = withFiles([], opened.messages.flatMap(m => m.changedFiles ?? []));
      expect(countOfFiles(allTurnFiles)).toBe(4);

      const undoOne = await chatService.bringFilesBack(chatId, [toDeleteFile]);
      expect(undoOne.files.map(f => f.outcome)).toEqual(['back']);
      expect(await fs.readFile(toDeleteFile, 'utf8')).toBe('remove me\n');
      await chatService.bringFilesBack(chatId, undefined, [undoOne.id]);
      await expect(fs.stat(toDeleteFile)).rejects.toThrow();

      const turn2Calls = turn2Part.files.flatMap(f => f.calls ?? []);
      const undoTurn2 = await chatService.bringFilesBack(chatId, undefined, turn2Calls);
      const writtenLate = undoTurn2.files.filter(({ outcome }) => outcome === 'unsure').map(({ path: file }) => file);
      expect([[], [bgFile]]).toContainEqual(writtenLate);
      if (writtenLate.length) await chatService.bringFilesBack(chatId, writtenLate, turn2Calls, undoTurn2.id);
      await expect(fs.stat(bgFile)).rejects.toThrow();
      expect(await fs.readFile(movedFile, 'utf8')).toBe('hello\nuniverse\n');
      await chatService.bringFilesBack(chatId, undefined, [undoTurn2.id]);
      expect(await fs.readFile(bgFile, 'utf8')).toBe('bg-output\n');

      const allPaths = (await chatService.getChangedFiles(chatId)).files.map(f => f.path);
      const undoAll = await chatService.bringFilesBack(chatId, allPaths);
      expect(undoAll.files.every(f => f.outcome === 'back')).toBe(true);
      expect(await fs.readFile(notesFile, 'utf8')).toBe(notesInitial);
      expect(await fs.readFile(toDeleteFile, 'utf8')).toBe('remove me\n');
      await expect(fs.stat(movedFile)).rejects.toThrow();
      await expect(fs.stat(bgFile)).rejects.toThrow();
      expect((await chatService.getChangedFiles(chatId)).asBefore.length).toBeGreaterThan(0);

      const redoAll = await chatService.bringFilesBack(chatId, undefined, [undoAll.id]);
      expect(redoAll.files.every(f => f.outcome === 'back')).toBe(true);
      expect(await fs.readFile(notesFile, 'utf8')).toBe(expectedNotes);
      expect(await fs.readFile(movedFile, 'utf8')).toBe('hello\nuniverse\n');
      expect(await fs.readFile(bgFile, 'utf8')).toBe('bg-output\n');
    },
  ],
  [
    'hand changes in between, two concurrent chats in the same folder, and switching a chat to a renamed folder never overwrite or lose work',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('shared-folder');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const letterFile = path.join(dir, 'Letter.txt');
      const sharedFile = path.join(dir, 'shared.txt');
      await fs.writeFile(letterFile, 'Original letter\n', 'utf8');
      await fs.writeFile(sharedFile, 'base-0\n', 'utf8');

      const handChat = nextId('hand-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(handChat, {
        clientId: 'hc1',
        text: 'rewrite letter and add checklist',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('rewrite letter and add checklist', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'Letter.txt', content: 'Agent draft\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'Checklist.txt', content: 'Agent list\n' } },
      ]);
      await goOn('rewrite letter and add checklist', 'Done.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const checklistFile = path.join(dir, 'Checklist.txt');
      await fs.writeFile(letterFile, 'My hand-edited letter\n', 'utf8');
      await fs.writeFile(checklistFile, 'Agent list + my own notes\n', 'utf8');

      const beforeUndo = await chatService.getChangedFiles(handChat);
      expect(beforeUndo.files.find(f => f.path === letterFile)?.isChangedSince).toBe(true);
      expect(beforeUndo.files.find(f => f.path === checklistFile)?.isChangedSince).toBe(true);

      const handUndo = await chatService.bringFilesBack(handChat, [letterFile, checklistFile]);
      const letterResult = handUndo.files.find(f => f.path === letterFile)!;
      const checklistResult = handUndo.files.find(f => f.path === checklistFile)!;
      expect(letterResult.outcome).toBe('beside');
      expect(letterResult.beside).toMatch(/^Letter \(\d{4}-\d\d-\d\d \d\d\.\d\d\)\.txt$/);
      expect(checklistResult.outcome).toBe('stays');
      expect(await fs.readFile(letterFile, 'utf8')).toBe('My hand-edited letter\n');
      expect(await fs.readFile(path.join(dir, letterResult.beside!), 'utf8')).toBe('Original letter\n');
      expect(await fs.readFile(checklistFile, 'utf8')).toBe('Agent list + my own notes\n');

      const chatA = nextId('concurrent-a');
      const chatB = nextId('concurrent-b');
      flujo.ai.thinks = true;
      await Promise.all([
        flujo.api().sendMessage(chatA, {
          clientId: 'ca1',
          text: 'WORK_IN_CHAT_A',
          when: 'now',
          setup: filesSetup(folder),
        }),
        flujo.api().sendMessage(chatB, {
          clientId: 'cb1',
          text: 'WORK_IN_CHAT_B',
          when: 'now',
          setup: filesSetup(folder),
        }),
      ]);
      await goOn('WORK_IN_CHAT_A', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'only-a.txt', content: 'from A\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'shared.txt', content: 'from A\n' } },
      ]);
      await goOn('WORK_IN_CHAT_A', 'Chat A finished.');

      await goOn('WORK_IN_CHAT_B', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'only-b.txt', content: 'from B\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'shared.txt', content: 'from B after A\n' } },
      ]);
      await goOn('WORK_IN_CHAT_B', 'Chat B finished.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const onlyA = path.join(dir, 'only-a.txt');
      const onlyB = path.join(dir, 'only-b.txt');
      expect((await chatService.getChangedFiles(chatA)).files.map(f => f.path)).toEqual(
        expect.arrayContaining([onlyA, sharedFile]),
      );
      expect((await chatService.getChangedFiles(chatB)).files.map(f => f.path)).toEqual(
        expect.arrayContaining([onlyB, sharedFile]),
      );

      const undoA = await chatService.bringFilesBack(chatA, [onlyA, sharedFile]);
      await expect(fs.stat(onlyA)).rejects.toThrow();
      expect(await fs.readFile(onlyB, 'utf8')).toBe('from B\n');
      expect(await fs.readFile(sharedFile, 'utf8')).toBe('from B after A\n');
      const sharedOutcome = undoA.files.find(f => f.path === sharedFile)!;
      expect(sharedOutcome.outcome).toBe('beside');
      expect(await fs.readFile(path.join(dir, sharedOutcome.beside!), 'utf8')).toBe('base-0\n');

      const renamedDir = `${dir}-renamed`;
      await fs.rename(dir, renamedDir);
      const renamedAdded = await setup.changeProjects('add', { path: renamedDir });
      const renamedFolder = folderOf(projectOf(renamedAdded.projects, renamedDir)!);
      await flujo.api().changeSetup(chatB, filesSetup(renamedFolder));
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatB, {
        clientId: 'cb2',
        text: 'continue after folder rename',
        when: 'now',
        setup: filesSetup(renamedFolder),
      });
      await goOn('continue after folder rename', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'after-rename.txt', content: 'in renamed folder\n' } },
      ]);
      await goOn('continue after folder rename', 'Continued in renamed folder.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect(await fs.readFile(path.join(renamedDir, 'after-rename.txt'), 'utf8')).toBe('in renamed folder\n');
    },
  ],
];

describe('everyday files and bringing them back', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
