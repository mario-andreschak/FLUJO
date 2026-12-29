/**
 * Everyday combinations on data made with older FLUJO releases (3.30.0, 3.40.0,
 * 3.45.0, 3.50.0, and 3.51.4): opening everything after upgrading, writing on,
 * correcting old messages (with words, files, PDFs, pictures), "Answer again",
 * "Go back", "Continue in a new chat", inspecting old file changes and bringing
 * files back, searching, exporting, renaming/moving/pinning/hiding/deleting and
 * restoring, running and editing old agents, agents with memory, automations,
 * apps, AIs, meetings, teams, workspaces, shared values, usage numbers, backups,
 * and going back to 3.51.4 after an hour — against the real FLUJO server, real
 * routes, real runs, real files, and restarts. Only the AI is played.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileNameOf, writtenTalk } from '@/frontend/chat/exportTalk';
import { createChatStore, messageOf, withNames } from '@/frontend/chat/store';
import { filesOf, savedFileOf, textOf } from '@/frontend/chat/talk/messageContent';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { mcpService as pageMcp } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { ownTimeZone, statisticsService, todayIn } from '@/frontend/services/statistics';
import type { FileReference } from '@/shared/types/chatPage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import type { ShownValues } from '@/shared/types/storage/globalValues';
import { canonicalRealpath } from '@/utils/realpath';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

type OldRelease = '3.30.0' | '3.40.0' | '3.45.0' | '3.50.0' | '3.51.4';

const TAG_OF: Record<OldRelease, string> = {
  '3.30.0': 'v330',
  '3.40.0': 'v340',
  '3.45.0': 'v345',
  '3.50.0': 'v350',
  '3.51.4': 'v3514',
};

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgYPgPAAEDAQBdlO9aAAAAAElFTkSuQmCC',
  'base64',
);
const TINY_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 12 Tf 20 100 Td (Harbour Invoice PDF) Tj ET\nendstream\nendobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\nxref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \n0000000229 00000 n \n0000000322 00000 n \ntrailer<</Size 6/Root 1 0 R>>\nstartxref\n392\n%%EOF\n',
  'utf8',
);

let flujo: RealChatServer;
let playedPort = '';
let tempRoot = '';
let activeRelease: OldRelease | undefined;
const projectDirOf = new Map<OldRelease, string>();
let localStorageMap = new Map<string, string>();
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

function installStandInDom(origin: string, initialPrefs: Record<string, unknown> = {}): void {
  localStorageMap = new Map<string, string>(
    Object.entries(initialPrefs).map(([k, v]) => [k, JSON.stringify(v)]),
  );
  const storage: Storage = {
    get length() { return localStorageMap.size; },
    clear() { localStorageMap.clear(); },
    getItem: (key: string) => localStorageMap.get(key) ?? null,
    key: (index: number) => [...localStorageMap.keys()][index] ?? null,
    removeItem: (key: string) => { localStorageMap.delete(key); },
    setItem: (key: string, value: string) => { localStorageMap.set(key, String(value)); },
  };
  const target = new EventTarget();
  Object.assign(globalThis, {
    localStorage: storage,
    sessionStorage: storage,
    window: Object.assign(target, {
      location: new URL(origin),
      localStorage: storage,
      sessionStorage: storage,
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

function lastAiHeard(): string {
  const raw = flujo.ai.told.at(-1) ?? '';
  try {
    const messages = JSON.parse(raw) as Array<{ content?: unknown }>;
    return messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  } catch {
    return raw;
  }
}

type PackedFixture = Record<string, { utf8?: string; base64?: string }>;

async function unpackReleaseFiles(
  packed: PackedFixture,
  destDir: string,
  jsonReplacements: ReadonlyArray<readonly [string, string]>,
  rawReplacements: ReadonlyArray<readonly [string, string]>,
  projHash: string,
): Promise<void> {
  for (const [rel, entry] of Object.entries(packed)) {
    const outRel = rel.replaceAll('__OLD_PROJECT_HASH__', projHash);
    const destPath = path.join(destDir, ...outRel.split('/'));
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    if (entry.utf8 !== undefined) {
      const isJsonLike = /\.(json|jsonl)$/i.test(outRel) && !outRel.includes('/git/');
      let text = entry.utf8;
      for (const [from, to] of isJsonLike ? jsonReplacements : rawReplacements) {
        text = text.split(from).join(to);
      }
      await fs.writeFile(destPath, text, 'utf8');
    } else if (entry.base64 !== undefined) {
      await fs.writeFile(destPath, Buffer.from(entry.base64, 'base64'));
    }
  }
}

async function prepareOldProjectRepo(ver: OldRelease): Promise<string> {
  const dir = path.join(tempRoot, `proj-${ver}-${(seq += 1)}`);
  await fs.mkdir(dir, { recursive: true });
  const realDir = await canonicalRealpath(dir);
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Harbour',
    GIT_AUTHOR_EMAIL: 'harbour@example.test',
    GIT_COMMITTER_NAME: 'Harbour',
    GIT_COMMITTER_EMAIL: 'harbour@example.test',
  };
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: realDir, env: gitEnv });
  await fs.writeFile(path.join(realDir, 'plan.txt'), 'Original line one\nOriginal line two\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: realDir, env: gitEnv });
  execFileSync('git', ['commit', '--quiet', '-m', 'init'], { cwd: realDir, env: gitEnv });
  // State left on disk after the old agent changed plan.txt
  await fs.writeFile(path.join(realDir, 'plan.txt'), 'Changed by old agent\nLine two updated\n', 'utf8');
  projectDirOf.set(ver, realDir);
  return realDir;
}

async function bootInitializedServer(): Promise<void> {
  (globalThis as { __flujo_shutdown_hooks_registered?: boolean }).__flujo_shutdown_hooks_registered = true;
  flowService.forgetFlows();
  pageMcp.clearToolsCache();
  pageMcp.clearCapabilitiesCache();
  await flujo.withApps(async () => {
    const { _resetWorkspaceMigrationState, migrateWorkspaceLayout } = flujo.part<
      typeof import('@/backend/services/workspace/migration')
    >('backend/services/workspace/migration');
    _resetWorkspaceMigrationState();
    await migrateWorkspaceLayout();
  });
  const { saveItem, loadItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  // Enable lazy MCP start so shipped Playwright browser does not spawn unnecessarily on every restart,
  // while echoapp and filesystem start immediately on first tool call.
  const currentSettings = await loadItem<Record<string, unknown>>(StorageKey.SPEECH_SETTINGS, {});
  await saveItem(StorageKey.SPEECH_SETTINGS, {
    ...currentSettings,
    mcp: { ...((currentSettings?.mcp as Record<string, unknown>) ?? {}), lazyStart: true },
  });
  const initRes = await fetch('/api/init');
  expect(initRes.status).toBe(200);
  const { ensureWorkspaceInitialized } = flujo.part<typeof import('@/backend/init')>('backend/init');
  await ensureWorkspaceInitialized('default-workspace');
  const { tidySavedChats } = flujo.part<typeof import('@/backend/execution/flow/savedChatUpkeep')>(
    'backend/execution/flow/savedChatUpkeep',
  );
  await tidySavedChats();
}

function stopCrons(): void {
  const globals = globalThis as Record<string, { stop?: () => void } | undefined>;
  for (const key of Object.keys(globals)) {
    if (key.startsWith('__flujo_') && key.endsWith('_cron')) globals[key]?.stop?.();
  }
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  stopCrons();
  const savedPrefs = Object.fromEntries(
    [...localStorageMap.entries()].map(([k, v]) => {
      try { return [k, JSON.parse(v)]; } catch { return [k, v]; }
    }),
  );
  await flujo.restart(meanwhile);
  installStandInDom(flujo.address, savedPrefs);
  await bootInitializedServer();
}

async function loadRelease(ver: OldRelease, options: { fresh?: boolean } = {}): Promise<{ tag: string; projectDir: string }> {
  const tag = TAG_OF[ver];
  if (!options.fresh && activeRelease === ver) {
    return { tag, projectDir: projectDirOf.get(ver)! };
  }
  const packedFile = path.resolve(__dirname, '..', 'fixtures', `release-${ver}`, 'files.json');
  const packed = JSON.parse(await fs.readFile(packedFile, 'utf8')) as PackedFixture;
  const dataRoot = await canonicalRealpath(process.env.FLUJO_DATA_DIR!);
  const projectDir = await prepareOldProjectRepo(ver);
  const projHash = createHash('sha1').update(path.resolve(projectDir)).digest('hex').slice(0, 16);
  const hasWorkspaces = ver !== '3.30.0' && ver !== '3.40.0';
  const echoScript = hasWorkspaces
    ? path.join(dataRoot, 'workspaces', 'default-workspace', 'mcp-servers', 'echoapp', 'server.mjs')
    : path.join(dataRoot, 'mcp-servers', 'echoapp', 'server.mjs');
  const personHome = `${dataRoot}-person`;

  const escapeJson = (s: string) => JSON.stringify(s).slice(1, -1);
  const jsonReplacements: Array<readonly [string, string]> = [
    ['__PLAYED_AI_PORT__', playedPort],
    ['__OLD_PROJECT_DIR__', escapeJson(projectDir)],
    ['__ECHO_APP_SCRIPT__', escapeJson(echoScript)],
    ['__FLUJO_DATA_DIR__', escapeJson(dataRoot)],
    ['__NODE_EXEC_PATH__', escapeJson(process.execPath)],
    ['__OLD_HOME_DIR__', escapeJson(personHome)],
  ];
  const rawReplacements: Array<readonly [string, string]> = [
    ['__PLAYED_AI_PORT__', playedPort],
    ['__OLD_PROJECT_DIR__', projectDir.replaceAll('\\', '/')],
    ['__ECHO_APP_SCRIPT__', echoScript],
    ['__FLUJO_DATA_DIR__', dataRoot],
    ['__NODE_EXEC_PATH__', process.execPath],
    ['__OLD_HOME_DIR__', personHome],
  ];

  let uiPrefs: Record<string, unknown> = {};
  if (packed['ui-preferences.json']?.utf8) {
    uiPrefs = JSON.parse(packed['ui-preferences.json'].utf8) as Record<string, unknown>;
  }

  stopCrons();
  await flujo.restart(async () => {
    for (const entry of await fs.readdir(dataRoot)) {
      await fs.rm(path.join(dataRoot, entry), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
    await unpackReleaseFiles(packed, dataRoot, jsonReplacements, rawReplacements, projHash);
  });

  installStandInDom(flujo.address, uiPrefs);
  await bootInitializedServer();
  if (!hasWorkspaces) await restartFlujo();
  activeRelease = ver;
  return { tag, projectDir };
}

async function personasAtRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  await waitUntil(
    async () => {
      await dispatcher().reconcilePersonaFlowDispatches();
      return (await dispatcher().listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      );
    },
    { timeoutMs: 20_000, waitingFor: 'agents with memory to settle' },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

async function verifyFilesDownloadable(files: readonly FileReference[], expectedBytes?: Buffer): Promise<void> {
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(file.href).toBeTruthy();
    if (file.href!.startsWith('data:')) {
      const base64 = file.href!.split(',')[1] ?? '';
      const bytes = Buffer.from(base64, 'base64');
      expect(bytes.length).toBeGreaterThan(0);
      if (expectedBytes) expect(bytes.equals(expectedBytes)).toBe(true);
    } else {
      const res = await fetch(file.href!);
      expect(res.status).toBe(200);
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(bytes.length).toBeGreaterThan(0);
      if (expectedBytes) expect(bytes.equals(expectedBytes)).toBe(true);
    }
  }
}

const open = (id: string) => flujo.api().openChat(id, { limit: 1_000 });

beforeAll(async () => {
  (globalThis as { __flujo_shutdown_hooks_registered?: boolean }).__flujo_shutdown_hooks_registered = true;
  tempRoot = await canonicalRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-everyday-old-data-')));
  flujo = await RealChatServer.start();
  installStandInDom(flujo.address);
  const models = (await (await fetch('/api/model')).json()) as Model[];
  const played = models.find(m => m.id === 'played')!;
  playedPort = new URL(played.baseUrl!).port;
});

afterEach(async () => {
  flujo.ai.finishAll();
  await personasAtRest();
});

afterAll(async () => {
  stopCrons();
  await flujo.close();
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

interface Row {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const ROWS: readonly Row[] = [
  ...(['3.30.0', '3.40.0', '3.45.0', '3.50.0', '3.51.4'] as const).map((ver): Row => ({
    what: 'opens everything made in the older version and still sees it after a restart',
    state: `full installation from FLUJO ${ver}`,
    run: async () => {
      const { tag } = await loadRelease(ver, { fresh: true });
      const device = new StandInDevice();
      const page = createChatStore(flujo.api(), device.storage());
      const leavePage = page.start();
      try {
        await waitUntil(() => page.getState().list.loaded, {
          timeoutMs: 15_000,
          waitingFor: `chat list of ${ver} to load`,
        });

        const allIds = await flujo.api().chatIds({});
        expect(allIds).not.toContain(`chat-deleted-${tag}`);
        for (const expectedId of [
          `chat-words-${tag}`,
          `chat-text-file-${tag}`,
          `chat-pdf-file-${tag}`,
          `chat-picture-${tag}`,
          `chat-app-${tag}`,
          `chat-thinking-${tag}`,
          `chat-corrected-${tag}`,
          `chat-split-${tag}`,
          `chat-again-${tag}`,
          `chat-stopped-${tag}`,
          `chat-failed-${tag}`,
          `chat-folder-${tag}`,
          `chat-helpers-${tag}`,
          `chat-pinned-${tag}`,
          `chat-kept-child-${tag}`,
          `chat-memory-${tag}`,
        ]) {
          expect(allIds).toContain(expectedId);
        }

        await waitUntil(
          () => page.getState().rows.get(`chat-pinned-${tag}`)?.pinned === true,
          { timeoutMs: 5_000, waitingFor: `old pinned chat-pinned-${tag} from ${ver} to appear pinned` },
        );

        const picSnap = await open(`chat-picture-${tag}`);
        const picMsg = picSnap.messages.find(m => m.id === 'pic1')!;
        await verifyFilesDownloadable(filesOf(picMsg), TINY_PNG);

        const pdfSnap = await open(`chat-pdf-file-${tag}`);
        const pdfMsg = pdfSnap.messages.find(m => m.id === 'pf1')!;
        await verifyFilesDownloadable(filesOf(pdfMsg), TINY_PDF);

        const flows = await flowService.loadFlows();
        const planner = flows.find(f => f.id === `planner-flow-${tag}`)!;
        expect(planner).toBeDefined();
        expect(planner.folder).toBe('Planning');
        expect(planner.nodes.filter(n => n.type === 'process')).toHaveLength(2);
        const versionsRes = await fetch(`/api/flow/${encodeURIComponent(planner.id)}/versions`);
        expect(versionsRes.status).toBe(200);
        const versionsBody = (await versionsRes.json()) as { versions?: unknown[] };
        expect((versionsBody.versions ?? []).length).toBeGreaterThanOrEqual(1);

        const automations = await plannedExecutionsService.list();
        const bell = automations.executions.find(a => a.execution.name === `Morning Bell ${tag}`)!;
        expect(bell).toBeDefined();
        const bellRuns = (await plannedExecutionsService.loadRuns(bell.execution.id))?.runs ?? [];
        expect(bellRuns.some(r => r.status === 'completed')).toBe(true);

        const servers = await pageMcp.loadServerConfigs();
        expect(Array.isArray(servers)).toBe(true);
        const serverList = servers as MCPServerConfig[];
        const echoApp = serverList.find(s => s.name === 'echoapp')!;
        const disabledApp = serverList.find(s => s.name === 'disabledapp')!;
        expect(echoApp?.disabled).toBe(false);
        expect((echoApp as { env?: Record<string, string> }).env?.APP_GREETING).toBe(`Servus_${tag}`);
        expect(disabledApp?.disabled).toBe(true);
        expect(serverList.some(s => s.name === 'filesystem')).toBe(true);

        const models = await modelService.loadModels();
        expect(models.map(m => m.provider)).toEqual(
          expect.arrayContaining(['openai', 'anthropic', 'gemini', 'openrouter', 'ollama']),
        );

        const sharedRes = await fetch('/api/env');
        expect(sharedRes.status).toBe(200);
        const sharedBody = (await sharedRes.json()) as { variables?: ShownValues };
        expect(sharedBody.variables?.HARBOUR_CITY?.value).toBe(`Trieste_${tag}`);

        if (ver !== '3.30.0') {
          const stats = await statisticsService.get(
            { range: { from: '2026-01-01', to: todayIn(ownTimeZone()) } },
            [],
          );
          expect(stats.summary.usage.totalTokens).toBeGreaterThan(0);
        }
        if (ver === '3.45.0' || ver === '3.50.0' || ver === '3.51.4') {
          const meeting = await flujo.api().meeting(`meeting-${tag}`);
          expect(meeting.title).toBe(`Harbour Council ${tag}`);
          const wsList = (await (await fetch('/api/workspaces')).json()) as { workspaces: Array<{ name: string }> };
          expect(wsList.workspaces.some(w => w.name === 'second-harbour')).toBe(true);
        }
        if (ver === '3.50.0' || ver === '3.51.4') {
          const goal = await flujo.api().goal(`chat-goal-${tag}`);
          expect(goal?.text).toBe(`Complete harbour checklist ${tag}`);
          const personas = await personasService.list();
          expect(personas.some(p => p.name === `Captain Mira ${tag}`)).toBe(true);
          const hiddenSnap = await open(`chat-hidden-${tag}`);
          expect(hiddenSnap.messages.some(m => textOf(m).includes(`Last pilot log ${tag}`))).toBe(true);
        }
        if (ver === '3.51.4') {
          const teamsRes = (await (await fetch('/api/ultrateam')).json()) as { teams: Array<{ title?: string }> };
          expect(teamsRes.teams.length).toBeGreaterThanOrEqual(1);
        }
      } finally {
        leavePage();
      }

      await restartFlujo();
      expect((await open(`chat-pinned-${tag}`)).row?.pinned).toBe(true);
    },
  })),

  {
    what: 'writes on in old chats with app calls, helpers, folder, goal, split branch, and surviving child of deleted chat',
    state: 'rich chats from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.51.4'] as const) {
        const { tag, projectDir } = await loadRelease(ver);
        const encodeTool = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        ).encodeToolName;

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(`chat-app-${tag}`, {
          clientId: 'ap2',
          text: `Ring echoapp again ${tag}`,
          when: 'now',
        });
        await flujo.ai.goOn(`Ring echoapp again ${tag}`, [
          { name: encodeTool('echoapp', 'echo_note'), args: { note: `second-bell-${tag}` } },
        ]);
        await flujo.ai.goOn(`Servus_${tag}: second-bell-${tag}`, `Echo confirmed ${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();
        const appSnap = await open(`chat-app-${tag}`);
        expect(appSnap.messages.some(m => textOf(m).includes(`Echo confirmed ${tag}.`))).toBe(true);

        const existingHelperParent = ver === '3.30.0' ? `chat-helpers-${tag}` : 'caca509c-6c67-4d3d-94a4-643b9d593d3c';
        const helpers = await flujo.api().helpers(existingHelperParent);
        expect(helpers.length).toBeGreaterThanOrEqual(1);
        await flujo.api().sendMessage(`chat-helpers-${tag}`, {
          clientId: 'hp2',
          text: `Thanks for the mooring check ${tag}`,
          when: 'now',
        });
        await flujo.rest();

        for (const childId of [`chat-split-${tag}`, `chat-kept-child-${tag}`]) {
          await flujo.api().sendMessage(childId, {
            clientId: 'ch2',
            text: `Continuing child ${childId}`,
            when: 'now',
          });
          await flujo.rest();
          expect(lastAiHeard()).toContain(`Continuing child ${childId}`);
        }

        if (ver === '3.51.4') {
          const folderSnap = await open(`chat-folder-${tag}`);
          expect(folderSnap.setup.folder?.path).toBe(projectDir);

          const goalBefore = await flujo.api().goal(`chat-goal-${tag}`);
          expect(goalBefore?.text).toBe(`Complete harbour checklist ${tag}`);
          await flujo.api().sendMessage(`chat-goal-${tag}`, {
            clientId: 'gl2',
            text: `Checklist item two ${tag}`,
            when: 'now',
          });
          await flujo.rest();
          expect((await flujo.api().goal(`chat-goal-${tag}`))?.text).toBe(`Complete harbour checklist ${tag}`);
        }

        await restartFlujo();
        expect((await open(`chat-split-${tag}`)).messages.some(m => m.id === 'ch2')).toBe(true);
        expect((await open(`chat-kept-child-${tag}`)).messages.some(m => m.id === 'ch2')).toBe(true);
      }
    },
  },

  {
    what: 'corrects an old message with a picture without losing the picture or its name',
    state: 'picture message from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver, { fresh: true });
        const device = new StandInDevice();
        const page = createChatStore(flujo.api(), device.storage());
        const leavePage = page.start();
        try {
          const picSnap = await open(`chat-picture-${tag}`);
          const pic1 = picSnap.messages.find(m => m.id === 'pic1')!;
          const oldFiles = filesOf(pic1);
          expect(oldFiles).toHaveLength(1);
          expect(oldFiles[0].name).toBe(`beacon-${tag}.png`);

          const versionId = await page.sendCorrected(`chat-picture-${tag}`, 'pic1', {
            text: `Corrected beacon question ${tag}`,
            mentions: [],
            files: oldFiles,
          });
          expect(versionId).toBeTruthy();
          await waitUntil(
            async () => (await open(versionId!)).messages.some(m => m.role === 'assistant'),
            { timeoutMs: 15_000, waitingFor: 'corrected picture answer' },
          );
          await flujo.rest();

          expect(lastAiHeard()).toContain(`Corrected beacon question ${tag}`);
          expect(lastAiHeard()).toContain('image_url');

          const verSnap = await open(versionId!);
          const editedMsg = verSnap.messages.find(m => m.role === 'user')!;
          expect(textOf(editedMsg)).toBe(`Corrected beacon question ${tag}`);
          await verifyFilesDownloadable(filesOf(editedMsg), TINY_PNG);

          await restartFlujo();
          const afterRestart = await open(versionId!);
          await verifyFilesDownloadable(filesOf(afterRestart.messages.find(m => m.role === 'user')!), TINY_PNG);
        } finally {
          leavePage();
        }
      }
    },
  },

  {
    what: 'corrects an old message with a PDF file without losing the PDF',
    state: 'PDF attachment message from 3.30.0, 3.45.0, and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.45.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver, { fresh: true });
        const device = new StandInDevice();
        const page = createChatStore(flujo.api(), device.storage());
        const leavePage = page.start();
        try {
          const pdfSnap = await open(`chat-pdf-file-${tag}`);
          const pf1 = pdfSnap.messages.find(m => m.id === 'pf1')!;
          const oldFiles = filesOf(pf1);
          expect(oldFiles).toHaveLength(1);
          expect(oldFiles[0].name).toBe(`invoice-${tag}.pdf`);

          const versionId = await page.sendCorrected(`chat-pdf-file-${tag}`, 'pf1', {
            text: `Corrected invoice question ${tag}`,
            mentions: [],
            files: oldFiles,
          });
          expect(versionId).toBeTruthy();
          await waitUntil(
            async () => (await open(versionId!)).messages.some(m => m.role === 'assistant'),
            { timeoutMs: 15_000, waitingFor: 'corrected PDF answer' },
          );
          await flujo.rest();

          expect(lastAiHeard()).toContain(`Corrected invoice question ${tag}`);
          expect(lastAiHeard()).toContain(`invoice-${tag}.pdf`);
          expect(lastAiHeard()).toContain(TINY_PDF.toString('base64'));

          const verSnap = await open(versionId!);
          const editedMsg = verSnap.messages.find(m => m.role === 'user')!;
          expect(textOf(editedMsg)).toBe(`Corrected invoice question ${tag}`);
          await verifyFilesDownloadable(filesOf(editedMsg), TINY_PDF);

          await restartFlujo();
          const afterRestart = await open(versionId!);
          await verifyFilesDownloadable(filesOf(afterRestart.messages.find(m => m.role === 'user')!), TINY_PDF);
        } finally {
          leavePage();
        }
      }
    },
  },

  {
    what: '"Answer again" on old messages with plain words, a picture, and a PDF file',
    state: 'old messages from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver);
        const device = new StandInDevice();
        const page = createChatStore(flujo.api(), device.storage());
        const leavePage = page.start();
        try {
          for (const [chatId, msgId, mustHear, bytes] of [
            [`chat-again-${tag}`, 'ag1', `Give weather report ${tag}`, undefined],
            [`chat-picture-${tag}`, 'pic1', 'image_url', TINY_PNG],
            [`chat-pdf-file-${tag}`, 'pf1', TINY_PDF.toString('base64'), TINY_PDF],
          ] as const) {
            const snap = await open(chatId);
            const msg = snap.messages.find(m => m.id === msgId)!;
            const againId = await page.sendCorrected(
              chatId,
              msg.id,
              { ...withNames(textOf(msg)), files: filesOf(msg) },
              { again: true },
            );
            expect(againId).toBeTruthy();
            await waitUntil(
              async () => (await open(againId!)).messages.some(m => m.role === 'assistant'),
              { timeoutMs: 15_000, waitingFor: 'answer again to finish' },
            );
            await flujo.rest();
            expect(lastAiHeard()).toContain(mustHear);
            const againSnap = await open(againId!);
            expect(againSnap.messages.some(m => m.role === 'assistant')).toBe(true);
            if (bytes) {
              const userMsg = againSnap.messages.find(m => m.role === 'user')!;
              await verifyFilesDownloadable(filesOf(userMsg), bytes);
            }
          }
        } finally {
          leavePage();
        }
      }
    },
  },

  {
    what: '"Go back" and Undo on old multi-turn messages and old messages with a PDF or picture',
    state: 'chats from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver, { fresh: true });
        const device = new StandInDevice();
        const page = createChatStore(flujo.api(), device.storage());
        const leavePage = page.start();
        try {
          page.openChat(`chat-words-${tag}`);
          await waitUntil(() => Boolean(messageOf(page.getState(), `chat-words-${tag}`, 'w2')), {
            timeoutMs: 10_000,
            waitingFor: 'w2 loaded in store',
          });
          const preview = await flujo.api().previewGoBack(`chat-words-${tag}`, 'w2');
          const opId = randomUUID();
          await flujo.api().goBack(`chat-words-${tag}`, 'w2', preview.previewId, 'chat-only', opId);
          expect((await open(`chat-words-${tag}`)).messages.some(m => m.id === 'w2')).toBe(false);

          await flujo.api().undoGoBack(`chat-words-${tag}`, opId);
          expect((await open(`chat-words-${tag}`)).messages.some(m => m.id === 'w2')).toBe(true);

          page.openChat(`chat-pdf-file-${tag}`);
          await waitUntil(() => Boolean(messageOf(page.getState(), `chat-pdf-file-${tag}`, 'pf1')), {
            timeoutMs: 10_000,
            waitingFor: 'pf1 loaded in store',
          });
          const pf1 = messageOf(page.getState(), `chat-pdf-file-${tag}`, 'pf1')!;
          const first = await page.firstToTakeOut(`chat-pdf-file-${tag}`, 'pf1', true);
          expect(first).toBe('pf1');
          const pdfPrev = await page.previewGoBack(`chat-pdf-file-${tag}`, first!);
          await page.goBack(`chat-pdf-file-${tag}`, pdfPrev, 'chat-only', {
            text: textOf(pf1),
            files: filesOf(pf1),
          });
          const draft = page.getState().drafts.get(`chat-pdf-file-${tag}`);
          expect(draft?.text).toBe(`Read invoice pdf ${tag}`);
          expect(draft?.files).toHaveLength(1);
          expect(draft?.files[0].name).toBe(`invoice-${tag}.pdf`);

          await restartFlujo();
          expect((await open(`chat-pdf-file-${tag}`)).messages.filter(m => m.role === 'user')).toHaveLength(0);
        } finally {
          leavePage();
        }
      }
    },
  },

  {
    what: '"Continue in a new chat" on old messages with words, picture, PDF, and saved tool file after deleting original',
    state: 'old chats from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver, { fresh: true });

        const picSnap = await open(`chat-picture-${tag}`);
        const picLastId = picSnap.messages.at(-1)!.id;
        const picBranch = nextId(`pic-branch-${tag}`);
        await flujo.api().branchChat(`chat-picture-${tag}`, picLastId, picBranch);

        const pdfSnap = await open(`chat-pdf-file-${tag}`);
        const pdfLastId = pdfSnap.messages.at(-1)!.id;
        const pdfBranch = nextId(`pdf-branch-${tag}`);
        await flujo.api().branchChat(`chat-pdf-file-${tag}`, pdfLastId, pdfBranch);

        if (ver === '3.30.0') {
          const memSnap = await open(`chat-memory-${tag}`);
          const toolMsg = memSnap.messages.find(m => m.role === 'tool' && savedFileOf(m) !== undefined)!;
          expect(toolMsg).toBeDefined();
          const memBranch = nextId(`mem-branch-${tag}`);
          await flujo.api().branchChat(`chat-memory-${tag}`, memSnap.messages.at(-1)!.id, memBranch);
          await flujo.api().deleteChats([`chat-memory-${tag}`]);
          await flujo.api().deleteForGood([`chat-memory-${tag}`]);
          const branchedTool = (await open(memBranch)).messages.find(m => m.role === 'tool' && savedFileOf(m) !== undefined)!;
          const saved = savedFileOf(branchedTool)!;
          const savedRes = await fetch(chatService.runResourceUrl(memBranch, saved.id, saved.chat));
          expect(savedRes.status).toBe(200);
          expect(await savedRes.text()).toContain('Pelikan');
        }

        await flujo.api().deleteChats([`chat-picture-${tag}`, `chat-pdf-file-${tag}`]);
        await flujo.api().deleteForGood([`chat-picture-${tag}`, `chat-pdf-file-${tag}`]);

        await verifyFilesDownloadable(filesOf((await open(picBranch)).messages.find(m => m.id === 'pic1')!), TINY_PNG);
        await verifyFilesDownloadable(filesOf((await open(pdfBranch)).messages.find(m => m.id === 'pf1')!), TINY_PDF);

        await flujo.api().sendMessage(pdfBranch, {
          clientId: 'br-follow',
          text: `Continue in branched PDF chat ${tag}`,
          when: 'now',
        });
        await flujo.rest();
        expect(lastAiHeard()).toContain(`Continue in branched PDF chat ${tag}`);
      }
    },
  },

  {
    what: 'exports an old chat with words, files, pictures, and meeting turns',
    state: 'old chats from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver);
        const device = new StandInDevice();
        const page = createChatStore(flujo.api(), device.storage());
        const leavePage = page.start();
        const words = {
          t: (key: string) => key,
          formatDayAndTime: (ts: number) => `t${ts}`,
          formatList: (list: readonly string[]) => [...list].join(', '),
          formatNumber: (n: number) => String(n),
        };
        try {
          const wordsMd = await (await writtenTalk(`chat-words-${tag}`, `Harbour Words: ${tag}?`, page, words)).text();
          expect(fileNameOf(`Harbour Words: ${tag}?`)).toBe(`Harbour Words ${tag}.md`);
          expect(wordsMd).toContain(`# Harbour Words: ${tag}?`);
          expect(wordsMd).toContain(`ambergris_${tag}`);

          const pdfMd = await (await writtenTalk(`chat-pdf-file-${tag}`, `Invoice ${tag}`, page, words)).text();
          expect(pdfMd).toContain(`Read invoice pdf ${tag}`);
          expect(pdfMd).toContain(`- invoice-${tag}.pdf`);

          const picMd = await (await writtenTalk(`chat-picture-${tag}`, `Beacon ${tag}`, page, words)).text();
          expect(picMd).toContain(`Inspect beacon picture ${tag}`);
          expect(picMd).toContain(`- beacon-${tag}.png`);

          if (ver === '3.51.4') {
            const meetMd = await (await writtenTalk(`meeting-${tag}`, `Harbour Council ${tag}`, page, words)).text();
            expect(meetMd).toContain(`# Harbour Council ${tag}`);
          }
        } finally {
          leavePage();
        }
      }
    },
  },
];

describe('everyday work on data from older FLUJO versions', () => {
  it.each(ROWS)('$what — $state', async ({ run }) => {
    await run();
  });
});
