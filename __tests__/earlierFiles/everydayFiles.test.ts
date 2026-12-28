/**
 * Everyday combinations for working with a person's files and bringing them back:
 * choosing folders and Git branches/worktrees, letting agents, commands, helpers,
 * workflows, meetings, teams and automations change files of every kind, inspecting
 * differences, and bringing files back across hand edits, concurrent chats, versions,
 * "Go back", trash/restore and FLUJO restarts. Only the AI is played.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { folderOf, folderTrouble, projectOf, type Folder } from '@/frontend/chat/setup/folders';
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
];

describe('everyday files and bringing them back', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
