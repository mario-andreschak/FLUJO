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
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileNameOf, writtenTalk } from '@/frontend/chat/exportTalk';
import { folderOf, projectOf } from '@/frontend/chat/setup/folders';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { createChatStore, messageOf, withNames } from '@/frontend/chat/store';
import { filesOf, savedFileOf, textOf } from '@/frontend/chat/talk/messageContent';
import { AgentDocument } from '@/frontend/components/Agents/page/agentDocument';
import { instructionsOf, withInstructions } from '@/frontend/components/Agents/steps/instructions';
import { BACKUP_PARTS } from '@/frontend/components/Settings/BackupParts';
import { actOnTeam, readChatTeams } from '@/frontend/components/Ultrateam/api';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { mcpService as pageMcp } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { changeSharedValues } from '@/frontend/services/sharedValues';
import { ownTimeZone, statisticsService, todayIn } from '@/frontend/services/statistics';
import { uploadInParts } from '@/frontend/utils/uploadInParts';
import { setSelectedWorkspace, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { BackupJob } from '@/shared/types/backup';
import { versionsOfMessage, type FileReference } from '@/shared/types/chatPage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import type { ShownValues } from '@/shared/types/storage/globalValues';
import { canonicalRealpath } from '@/utils/realpath';
import { LeaseRecord, WorkRecord } from '../fixtures/release-3.51.4/agentRecords';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer } from '../helpers/realChatServer';
import { removeWithRetry } from '@/utils/transientFileRetry';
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

/** What the AI was told the last time somebody asked it about this. The teams and meetings of the old data ask it meanwhile too. */
function lastAiHeard(about: string, since = 0): string {
  const heard = flujo.ai.told.slice(since).map(told => (JSON.parse(told) as Array<{ content?: unknown }>)
    .map(({ content }) => (typeof content === 'string' ? content : JSON.stringify(content))).join('\n'));
  return heard.findLast(words => words.includes(about)) ?? '';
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
      const bytes = Buffer.from(entry.base64, 'base64');
      const isAboutMovedFolder = outRel.endsWith('/git/config');
      await fs.writeFile(destPath, isAboutMovedFolder ? bytes.toString('utf8').replace('worktree = /tmp/', 'worktree = /moved-away/') : bytes);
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
    const { closeConversationSearch } = flujo.part<
      typeof import('@/backend/execution/flow/conversationSearchWorker')
    >('backend/execution/flow/conversationSearchWorker');
    await closeConversationSearch().catch(() => undefined);
    const { _resetWorkspaceMigrationState, migrateWorkspaceLayout } = flujo.part<
      typeof import('@/backend/services/workspace/migration')
    >('backend/services/workspace/migration');
    _resetWorkspaceMigrationState();
    await migrateWorkspaceLayout();
  });
  (globalThis as { __flujoConversationIndexes?: Map<string, unknown> }).__flujoConversationIndexes?.clear();
  (globalThis as { __flujoConversationMarks?: Map<string, unknown> }).__flujoConversationMarks?.clear();
  const { saveItem, loadItem, verifyStorage } = flujo.part<typeof import('@/utils/storage/backend')>(
    'utils/storage/backend',
  );
  // Enable lazy MCP start so shipped Playwright browser does not spawn unnecessarily on every restart,
  // while echoapp and filesystem start immediately on first tool call.
  const currentSettings = await loadItem<Record<string, unknown>>(StorageKey.SPEECH_SETTINGS, {});
  await saveItem(StorageKey.SPEECH_SETTINGS, {
    ...currentSettings,
    mcp: { ...((currentSettings?.mcp as Record<string, unknown>) ?? {}), lazyStart: true },
  });
  await flujo.withApps(async () => {
    await verifyStorage();
    await flujo
      .part<typeof import('@/backend/services/statistics')>('backend/services/statistics')
      .replayStatisticsEvents();
    await flujo
      .part<typeof import('@/backend/services/flow/defaultAgent')>('backend/services/flow/defaultAgent')
      .ensureDefaultFlujoAgent()
      .catch(() => undefined);
    await flujo
      .part<typeof import('@/backend/services/enduringAgents/directoryShardingMigration')>(
        'backend/services/enduringAgents/directoryShardingMigration',
      )
      .migrateEnduringAgentDirectoryShards();
    await flujo
      .part<typeof import('@/backend/services/mcp/shippedServerMigration')>(
        'backend/services/mcp/shippedServerMigration',
      )
      .migrateShippedMcpServers();
    const enduring = flujo.part<typeof import('@/backend/services/enduringAgents')>(
      'backend/services/enduringAgents',
    );
    await enduring.reconcilePersonaRoleBehaviors();
    await enduring.repairPersonasAtWork();
    await enduring.startPersonaFlowDispatcher();
    flujo
      .part<typeof import('@/backend/execution/flow/conversationSearchWorker')>(
        'backend/execution/flow/conversationSearchWorker',
      )
      .startConversationSearch();
    await flujo
      .part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler')
      .getSchedulerService()
      .start();
  });
  const { tidySavedChats } = flujo.part<typeof import('@/backend/execution/flow/savedChatUpkeep')>(
    'backend/execution/flow/savedChatUpkeep',
  );
  await tidySavedChats();
}

async function stopCrons(): Promise<void> {
  const globals = globalThis as unknown as Record<string, { stop?: () => void } | undefined>;
  for (const key of Object.keys(globals)) {
    if (key.startsWith('__flujo_') && key.endsWith('_cron')) {
      globals[key]?.stop?.();
      delete globals[key];
    }
  }
  await flujo
    .part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler')
    .getSchedulerService()
    .rest(true)
    .catch(() => undefined);
  flujo
    .part<typeof import('@/backend/services/enduringAgents')>('backend/services/enduringAgents')
    .stopPersonaGoalRuntime();
  await flujo
    .part<typeof import('@/backend/execution/flow/conversationSearchWorker')>(
      'backend/execution/flow/conversationSearchWorker',
    )
    .closeConversationSearch()
    .catch(() => undefined);
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await stopCrons();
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

  await stopCrons();
  await flujo.restart(async () => {
    for (const entry of await fs.readdir(dataRoot)) {
      await removeWithRetry(path.join(dataRoot, entry));
    }
    await unpackReleaseFiles(packed, dataRoot, jsonReplacements, rawReplacements, projHash);
  });

  installStandInDom(flujo.address, uiPrefs);
  await bootInitializedServer();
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

async function inWorkspace<T>(workspace: string, fn: () => Promise<T>): Promise<T> {
  const prevFetch = globalThis.fetch;
  setSelectedWorkspace(workspace);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/v1/'))) {
      const hasWs = new URL(input, flujo.address).searchParams.has('workspace');
      return prevFetch(hasWs ? input : withWorkspaceUrl(input, workspace), init);
    }
    return prevFetch(input, init);
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = prevFetch;
    setSelectedWorkspace('default-workspace');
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
  await stopCrons();
});

afterAll(async () => {
  await stopCrons();
  await flujo.close();
  if (tempRoot) await removeWithRetry(tempRoot);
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
          expect(lastAiHeard(`Continuing child ${childId}`)).toContain(`Continuing child ${childId}`);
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
            mentions: {},
            files: oldFiles,
          });
          expect(versionId).toBeTruthy();
          await waitUntil(
            async () => (await open(versionId!)).messages.some(m => m.role === 'assistant'),
            { timeoutMs: 15_000, waitingFor: 'corrected picture answer' },
          );
          await flujo.rest();

          expect(lastAiHeard(`Corrected beacon question ${tag}`)).toContain(`Corrected beacon question ${tag}`);
          expect(lastAiHeard(`Corrected beacon question ${tag}`)).toContain('image_url');

          const verSnap = await open(versionId!);
          const editedMsg = verSnap.messages.find(m => m.role === 'user')!;
          expect(textOf(editedMsg)).toBe(`Corrected beacon question ${tag}`);
          await verifyFilesDownloadable(filesOf(editedMsg), TINY_PNG);

          if (ver === '3.51.4') {
            await restartFlujo();
            const afterRestart = await open(versionId!);
            await verifyFilesDownloadable(filesOf(afterRestart.messages.find(m => m.role === 'user')!), TINY_PNG);
          }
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
        const { tag } = await loadRelease(ver);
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
            mentions: {},
            files: oldFiles,
          });
          expect(versionId).toBeTruthy();
          await waitUntil(
            async () => (await open(versionId!)).messages.some(m => m.role === 'assistant'),
            { timeoutMs: 15_000, waitingFor: 'corrected PDF answer' },
          );
          await flujo.rest();

          expect(lastAiHeard(`Corrected invoice question ${tag}`)).toContain(`Corrected invoice question ${tag}`);
          expect(lastAiHeard(`Corrected invoice question ${tag}`)).toContain(`invoice-${tag}.pdf`);
          expect(lastAiHeard(`Corrected invoice question ${tag}`)).toContain(TINY_PDF.toString('base64'));

          const verSnap = await open(versionId!);
          const editedMsg = verSnap.messages.find(m => m.role === 'user')!;
          expect(textOf(editedMsg)).toBe(`Corrected invoice question ${tag}`);
          await verifyFilesDownloadable(filesOf(editedMsg), TINY_PDF);

          if (ver === '3.51.4') {
            await restartFlujo();
            const afterRestart = await open(versionId!);
            await verifyFilesDownloadable(filesOf(afterRestart.messages.find(m => m.role === 'user')!), TINY_PDF);
          }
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
      for (const ver of ['3.51.4', '3.30.0'] as const) {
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
            const toldBefore = flujo.ai.told.length;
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
            expect(lastAiHeard(mustHear, toldBefore)).toContain(mustHear);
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
      activeRelease = undefined;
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
        expect(lastAiHeard(`Continue in branched PDF chat ${tag}`)).toContain(`Continue in branched PDF chat ${tag}`);
      }
      activeRelease = undefined;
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
          formatDayAndTime: (ts: string | number | Date) => `t${String(ts)}`,
          formatList: (list: Iterable<string>) => [...list].join(', '),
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

  {
    what: 'writes on in old plain-words, thinking, stopped, and failed chats',
    state: 'chats from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.51.4', '3.30.0'] as const) {
        const { tag } = await loadRelease(ver);
        for (const [chatId, prompt] of [
          [`chat-words-${tag}`, `Third turn on ambergris_${tag}`],
          [`chat-thinking-${tag}`, `Next tide check ${tag}`],
          [`chat-stopped-${tag}`, `Resume after stop ${tag}`],
          [`chat-failed-${tag}`, `Retry after outage ${tag}`],
        ] as const) {
          await flujo.api().sendMessage(chatId, {
            clientId: nextId('follow'),
            text: prompt,
            when: 'now',
          });
          await flujo.rest();
          expect(lastAiHeard(prompt)).toContain(prompt);
          const snap = await open(chatId);
          expect(snap.messages.some(m => textOf(m).includes(prompt))).toBe(true);
          expect(snap.messages.at(-1)?.role).toBe('assistant');
        }
      }
      await restartFlujo();
      expect((await open('chat-stopped-v330')).messages.some(m => textOf(m).includes('Resume after stop v330'))).toBe(true);
      expect((await open('chat-failed-v330')).messages.some(m => textOf(m).includes('Retry after outage v330'))).toBe(true);
    },
  },

  {
    what: 'writes on in old chats that carry a text file, a PDF, and a picture',
    state: 'attachment chats from 3.30.0, 3.40.0, and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.40.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver);

        await flujo.api().sendMessage(`chat-text-file-${tag}`, {
          clientId: nextId('tf'),
          text: `Follow up on notes ${tag}`,
          when: 'now',
        });
        await flujo.rest();
        expect(lastAiHeard(`Follow up on notes ${tag}`)).toContain(`notes-${tag}.txt`);
        expect(lastAiHeard(`Follow up on notes ${tag}`)).toContain(`Follow up on notes ${tag}`);

        await flujo.api().sendMessage(`chat-pdf-file-${tag}`, {
          clientId: nextId('pf'),
          text: `Follow up on invoice ${tag}`,
          when: 'now',
        });
        await flujo.rest();
        expect(lastAiHeard(`Follow up on invoice ${tag}`)).toContain(`Follow up on invoice ${tag}`);

        await flujo.api().sendMessage(`chat-picture-${tag}`, {
          clientId: nextId('pc'),
          text: `Follow up on beacon ${tag}`,
          when: 'now',
        });
        await flujo.rest();
        expect(lastAiHeard(`Follow up on beacon ${tag}`)).toContain('image_url');
        expect(lastAiHeard(`Follow up on beacon ${tag}`)).toContain(`Follow up on beacon ${tag}`);
      }
    },
  },

  {
    what: 'corrects an old plain-words message and an already-corrected old chat',
    state: 'plain and multi-version chats from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.51.4', '3.30.0'] as const) {
        const { tag } = await loadRelease(ver);
        const device = new StandInDevice();
        const page = createChatStore(flujo.api(), device.storage());
        const leavePage = page.start();
        try {
          const wordsVerId = await page.sendCorrected(`chat-words-${tag}`, 'w1', {
            text: `Edited harbour question ${tag}`,
            mentions: {},
            files: [],
          });
          expect(wordsVerId).toBeTruthy();
          await waitUntil(
            async () => (await open(wordsVerId!)).messages.some(m => m.role === 'assistant'),
            { timeoutMs: 15_000, waitingFor: 'edited words answer' },
          );
          await flujo.rest();
          expect(lastAiHeard(`Edited harbour question ${tag}`)).toContain(`Edited harbour question ${tag}`);

          const corrVerId = await page.sendCorrected(`chat-corrected-${tag}`, 'cm1', {
            text: `Pier nine final revision ${tag}`,
            mentions: {},
            files: [],
          });
          expect(corrVerId).toBeTruthy();
          await waitUntil(
            async () => (await open(corrVerId!)).messages.some(m => m.role === 'assistant'),
            { timeoutMs: 15_000, waitingFor: 'third version answer' },
          );
          await flujo.rest();

          const newSnap = await open(corrVerId!);
          const versions = versionsOfMessage(newSnap.row.versions ?? [], 'cm1');
          expect(versions.length).toBeGreaterThanOrEqual(2);

          if (ver === '3.51.4') {
            await restartFlujo();
            const after = await open(corrVerId!);
            expect(textOf(after.messages.find(m => m.role === 'user')!)).toContain(`Pier nine final revision ${tag}`);
          }
        } finally {
          leavePage();
        }
      }
    },
  },

  {
    what: 'looks at what an old answer changed in a folder and brings files back',
    state: 'folder snapshots from 3.40.0 and 3.51.4 of a folder that was moved since',
    run: async () => {
      for (const ver of ['3.40.0', '3.51.4'] as const) {
        const { tag, projectDir } = await loadRelease(ver, { fresh: true });
        const changes = await chatService.getChangedFiles(`chat-folder-${tag}`);
        expect(changes.files.map(f => path.basename(f.shown))).toContain('plan.txt');

        const changedFile = changes.files.find(f => path.basename(f.shown) === 'plan.txt')!;
        const steps = await chatService.getStepsOfFile(`chat-folder-${tag}`, changedFile.path);
        expect(steps.length).toBeGreaterThanOrEqual(1);
        expect(steps[0].lines.some(l => l.text.includes('Changed by old agent'))).toBe(true);

        const brought = await chatService.bringFilesBack(`chat-folder-${tag}`, [changedFile.path]);
        expect(brought.files).toHaveLength(1);
        expect(brought.files[0].outcome).toBe('back');
        expect(path.basename(brought.files[0].shown)).toBe('plan.txt');

        const diskText = await fs.readFile(path.join(projectDir, 'plan.txt'), 'utf8');
        expect(diskText).toBe('Original line one\nOriginal line two\n');

        const after = await chatService.getChangedFiles(`chat-folder-${tag}`);
        expect(after.asBefore.map(f => path.basename(f.shown))).toContain('plan.txt');
      }
    },
  },

  {
    what: 'searches for a word of an old chat across all chats and inside an old chat',
    state: 'old chats from 3.30.0, 3.45.0, and 3.51.4',
    run: async () => {
      for (const ver of ['3.51.4', '3.45.0', '3.30.0'] as const) {
        const { tag } = await loadRelease(ver);

        const byTitle = await flujo.api().list({ q: `ambergris_${tag}` });
        expect(byTitle.rows.some(r => r.id === `chat-words-${tag}`)).toBe(true);

        await waitUntil(
          async () => {
            const byContent = await flujo.api().searchChats({ q: `Second turn on ambergris_${tag}` });
            return (byContent.indexed ?? 1) >= 1 && byContent.hits.some(h => h.chat.id === `chat-words-${tag}`);
          },
          { timeoutMs: 15_000, waitingFor: `content search for ambergris_${tag}` },
        );

        const byThinkingReply = await flujo.api().searchChats({ q: 'high tide is at 06:15' });
        expect(byThinkingReply.hits.some(h => h.chat.id === `chat-thinking-${tag}`)).toBe(true);

        const inChat = await flujo.api().findInChat(`chat-words-${tag}`, `ambergris_${tag}`);
        expect(inChat.hits.length).toBeGreaterThanOrEqual(2);
      }
    },
  },

  {
    what: 'renames, moves to a folder, pins, hides, deletes and brings back an old chat',
    state: 'old chats from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.30.0', '3.51.4'] as const) {
        const { tag, projectDir } = await loadRelease(ver);
        const id = `chat-thinking-${tag}`;

        await flujo.api().renameChat(id, `Renamed Tide Watch ${tag}`);
        expect((await open(id)).row.title).toBe(`Renamed Tide Watch ${tag}`);

        const setupServices = createSetupServices();
        const projects = await setupServices.projects();
        const proj = projectOf(projects, projectDir) ?? (await setupServices.changeProjects('add', { path: projectDir })).projects.find(p => p.path === projectDir)!;
        await flujo.api().changeSetup(id, { answerer: (await open(id)).setup.answerer, apps: [], level: 'never', folder: folderOf(proj) });
        expect((await open(id)).setup.folder?.path).toBe(projectDir);

        await flujo.api().markChats([id], { pinned: true, archivedAt: Date.now() });
        const archivedRows = (await flujo.api().list({ view: 'archived' })).rows;
        const archivedRow = archivedRows.find(r => r.id === id);
        expect(archivedRow?.pinned).toBe(true);
        expect(typeof archivedRow?.archivedAt).toBe('number');
        await flujo.api().markChats([id], { archivedAt: null });

        await flujo.api().deleteChats([id]);
        expect((await flujo.api().list({ view: 'deleted' })).rows.some(r => r.id === id)).toBe(true);
        await flujo.api().restoreChats([id]);
        expect((await flujo.api().list({ view: 'active' })).rows.some(r => r.id === id)).toBe(true);

        if (ver === '3.51.4') {
          await restartFlujo();
          const snap = await open(id);
          expect(snap.row.title).toBe(`Renamed Tide Watch ${tag}`);
          expect(snap.row.pinned).toBe(true);
          expect(snap.setup.folder?.path).toBe(projectDir);
        }
      }
    },
  },

  {
    what: 'runs old agents, automations and apps, changes and saves them, and runs them again',
    state: 'agents, automations, and apps from 3.30.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.51.4', '3.30.0'] as const) {
        const { tag } = await loadRelease(ver);

        const loadedFlow = await flowService.readFlow(`planner-flow-${tag}`, 'default-workspace');
        expect(loadedFlow).not.toBeNull();
        const doc = new AgentDocument(
          loadedFlow!,
          (base, mine, keepsVersion) => flowService.saveChanges(base, mine, { workspace: 'default-workspace', keepsVersion }),
          () => true,
        );
        const step1 = doc.getState().agent.nodes.find(n => n.id === 'step1')!;
        expect(instructionsOf(doc.getState().agent, step1)).toBeTruthy();
        doc.change(flow => withInstructions(flow, 'step1', `Updated harbour outline rule ${tag}.`));
        await doc.flush();
        expect(doc.getState().saving).toBe('saved');

        const configs = (await pageMcp.loadServerConfigs()) as MCPServerConfig[];
        const echoCfg = configs.find(c => c.name === 'echoapp')!;
        expect(echoCfg).toBeDefined();
        const savedApp = await pageMcp.updateServerConfig('echoapp', {
          ...echoCfg,
          env: { ...(echoCfg.env ?? {}), APP_GREETING: `Ahoy_${tag}` },
        });
        expect(savedApp.success).toBe(true);

        const encodeTool = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        ).encodeToolName;
        const appChat = nextId(`run-app-${tag}`);
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(appChat, {
          clientId: 'ra1',
          text: `Check updated greeting ${tag}`,
          setup: { answerer: { kind: 'agent', id: `app-flow-${tag}`, name: `App Caller ${tag}` }, apps: [], level: 'never' },
          when: 'now',
        });
        await flujo.ai.goOn(`Check updated greeting ${tag}`, [
          { name: encodeTool('echoapp', 'echo_note'), args: { note: `harbour-${tag}` } },
        ]);
        await flujo.ai.goOn(`Ahoy_${tag}: harbour-${tag}`, `Updated app replied Ahoy_${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();

        const listed = await plannedExecutionsService.list({ throwOnError: true });
        const bell = listed.executions.find(a => a.execution.name === `Morning Bell ${tag}`)!;
        expect(bell).toBeDefined();
        const runsBefore = (await plannedExecutionsService.loadRuns(bell.execution.id))?.runs ?? [];
        expect(runsBefore.length).toBeGreaterThanOrEqual(1);

        const updated = await plannedExecutionsService.update(bell.execution.id, {
          prompt: `Updated bell chime ${tag}`,
        });
        expect(updated.success).toBe(true);

        const triggered = await plannedExecutionsService.runNow(bell.execution.id);
        expect(triggered.success).toBe(true);
        await waitUntil(
          async () => {
            const runs = (await plannedExecutionsService.loadRuns(bell.execution.id))?.runs ?? [];
            return runs.some(r => r.runId === triggered.runId && r.status === 'completed');
          },
          { timeoutMs: 20_000, waitingFor: 'updated automation run to complete' },
        );
        await flujo.rest();
        expect(flujo.ai.told.some(t => t.includes(`Updated harbour outline rule ${tag}.`))).toBe(true);
        expect(lastAiHeard(`Updated bell chime ${tag}`)).toContain(`Updated bell chime ${tag}`);

        if (ver === '3.30.0') {
          await restartFlujo();
          const savedPlanner = await flowService.readFlow(`planner-flow-${tag}`, 'default-workspace');
          expect(instructionsOf(savedPlanner!, savedPlanner!.nodes.find(n => n.id === 'step1')!)).toContain(
            `Updated harbour outline rule ${tag}.`,
          );
        }
      }
    },
  },

  {
    what: 'asks the old agent with memory for what he knew and updates its memories',
    state: 'agents with memory from 3.50.0 and 3.51.4',
    run: async () => {
      for (const ver of ['3.50.0', '3.51.4'] as const) {
        const { tag } = await loadRelease(ver, { fresh: true });
        const personas = await personasService.list();
        const mira = personas.find(p => p.name.includes(`Captain Mira ${tag}`))!;
        expect(mira).toBeDefined();

        const notesBefore = await personasService.notes(mira.id, 'important=50&remembered=50');
        const allNotes = Object.values(notesBefore.groups).flatMap(g => g?.notes ?? []);
        const pelikan = allNotes.find(n => n.note.content.includes(`Pelikan_${tag}`))!;
        expect(pelikan).toBeDefined();

        await personasService.pinMemory(mira.id, pelikan.note.id, true);

        await flujo.api().sendMessage(`chat-memory-${tag}`, {
          clientId: nextId('mem-ask'),
          text: `What was the harbour gate code word ${tag}?`,
          when: 'now',
        });
        await personasAtRest();
        await waitUntil(
          async () => {
            const msgs = (await open(`chat-memory-${tag}`)).messages;
            return msgs.at(-1)?.role === 'assistant';
          },
          { timeoutMs: 20_000, waitingFor: 'Captain Mira answer' },
        );
        expect(flujo.ai.told.some(t => t.includes(`Pelikan_${tag}`))).toBe(true);

        const created = await personasService.createMemory(mira.id, {
          content: `The reserve lighthouse lamp is Kormoran_${tag}.`,
          requestId: `mem_kormoran_${tag}`,
        });
        expect(created.content).toContain(`Kormoran_${tag}`);

        if (ver === '3.51.4') {
          await restartFlujo();
          const notesAfter = await personasService.notes(mira.id, 'important=50&remembered=50');
          const contents = Object.values(notesAfter.groups)
            .flatMap(g => g?.notes ?? [])
            .map(n => n.note.content);
          expect(contents.some(c => c.includes(`Pelikan_${tag}`))).toBe(true);
          expect(contents.some(c => c.includes(`Kormoran_${tag}`))).toBe(true);
        }
      }
    },
  },

  {
    what: 'uses and updates old AIs, meetings, teams, second workspace, shared values, and usage numbers',
    state: 'full multi-workspace installation from 3.51.4',
    run: async () => {
      const { tag } = await loadRelease('3.51.4', { fresh: true });

      const models = await modelService.loadModels();
      expect(models.map(m => m.provider)).toEqual(
        expect.arrayContaining(['openai', 'anthropic', 'gemini', 'openrouter', 'ollama']),
      );
      const claude = models.find(m => m.id === 'old-anthropic-v3514')!;
      await modelService.updateModel({ ...claude, displayName: 'Updated Claude Harbour' });
      expect((await modelService.loadModels()).find(m => m.id === 'old-anthropic-v3514')?.displayName).toBe(
        'Updated Claude Harbour',
      );

      const envBefore = (await (await fetch('/api/env')).json()) as { variables: ShownValues };
      expect(envBefore.variables.HARBOUR_CITY?.value).toBe('Trieste_v3514');
      const envAfter = await changeSharedValues({
        action: 'setAll',
        variables: {
          ...envBefore.variables,
          HARBOUR_CITY: {
            value: 'Venice_v3514',
            metadata: { isSecret: false, description: 'Updated harbour city' },
          },
        },
      });
      expect(envAfter.HARBOUR_CITY?.value).toBe('Venice_v3514');

      const stats = await statisticsService.get({ range: { from: '2026-01-01', to: todayIn(ownTimeZone()) } }, []);
      expect(stats.summary.usage.totalTokens).toBeGreaterThan(0);

      const meetingBefore = await flujo.api().meeting(`meeting-${tag}`);
      expect(meetingBefore.title).toContain(`Harbour Council ${tag}`);
      await flujo.api().noteInMeeting(`meeting-${tag}`, 'Bring extra mooring lines');
      const meetingNotes = await flujo.api().notesOfMeeting(`meeting-${tag}`);
      expect(meetingNotes.some(n => n.content.includes('Bring extra mooring lines'))).toBe(true);
      const msgCountBefore = (await open(`meeting-${tag}`)).messages.length;
      await flujo.api().goOnWithMeeting(`meeting-${tag}`, 1);
      await waitUntil(
        async () => (await open(`meeting-${tag}`)).messages.length > msgCountBefore,
        { timeoutMs: 20_000, waitingFor: 'meeting round to speak' },
      );
      await flujo.rest();

      const teams = await readChatTeams();
      expect(teams.length).toBeGreaterThanOrEqual(1);
      const teamId = teams[0].teamId;
      const stoppedTeam = await actOnTeam(teamId, { action: 'stop' });
      expect(stoppedTeam.team.teamId).toBe(teamId);

      await inWorkspace('second-harbour', async () => {
        const ws2Snap = await open(`chat-ws2-${tag}`);
        expect(ws2Snap.messages.some(m => textOf(m).includes(`Hello from second workspace ${tag}`))).toBe(true);
        await flujo.api().sendMessage(`chat-ws2-${tag}`, {
          clientId: 'ws2-2',
          text: `Second turn in second workspace ${tag}`,
          when: 'now',
        });
        await flujo.rest();
        expect(lastAiHeard(`Second turn in second workspace ${tag}`)).toContain(`Second turn in second workspace ${tag}`);
      });

      await restartFlujo();
      expect((await modelService.loadModels()).find(m => m.id === 'old-anthropic-v3514')?.displayName).toBe(
        'Updated Claude Harbour',
      );
      const envReloaded = (await (await fetch('/api/env')).json()) as { variables: ShownValues };
      expect(envReloaded.variables.HARBOUR_CITY?.value).toBe('Venice_v3514');
      await inWorkspace('second-harbour', async () => {
        expect((await open(`chat-ws2-${tag}`)).messages.some(m => m.id === 'ws2-2')).toBe(true);
      });
    },
  },

  {
    what: 'makes a backup of upgraded old data and brings it back in a fresh workspace',
    state: 'upgraded installation from 3.30.0',
    run: async () => {
      const { tag } = await loadRelease('3.30.0', { fresh: true });
      const selections = BACKUP_PARTS.map(p => p.key);

      const startRes = await fetch('/api/backups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selections }),
      });
      expect(startRes.status).toBe(202);
      const { backup: started } = (await startRes.json()) as { backup: BackupJob };

      await waitUntil(
        async () => {
          const { backups } = (await (await fetch('/api/backups')).json()) as { backups: BackupJob[] };
          return backups.find(b => b.id === started.id)?.state === 'finished';
        },
        { timeoutMs: 20_000, waitingFor: 'backup finished' },
      );

      const fileRes = await fetch(`/api/backups/${started.id}/file`);
      expect(fileRes.status).toBe(200);
      const archiveBytes = Buffer.from(await fileRes.arrayBuffer());
      expect(archiveBytes.length).toBeGreaterThan(100);

      const createWs = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'restored-harbour' }),
      });
      expect([200, 201]).toContain(createWs.status);

      await inWorkspace('restored-harbour', async () => {
        const uploadId = await uploadInParts(
          new Blob([archiveBytes], { type: 'application/gzip' }),
          '&workspace=restored-harbour',
          { id: randomUUID() },
        );
        const restoreRes = await fetch('/api/backups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            selections,
            from: { uploadId, fileName: 'harbour-backup.tar.gz' },
            look: true,
          }),
        });
        expect(restoreRes.status).toBe(202);
        const { backup: restoreJob } = (await restoreRes.json()) as { backup: BackupJob };

        await waitUntil(
          async () => {
            const { backups } = (await (await fetch('/api/backups')).json()) as { backups: BackupJob[] };
            const state = backups.find(b => b.id === restoreJob.id)?.state;
            return state === 'review' || state === 'finished';
          },
          { timeoutMs: 20_000, waitingFor: 'restore preview ready' },
        );

        await fetch(`/api/backups/${restoreJob.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true }),
        });

        await waitUntil(
          async () => {
            const { backups } = (await (await fetch('/api/backups')).json()) as { backups: BackupJob[] };
            return backups.find(b => b.id === restoreJob.id)?.state === 'finished';
          },
          { timeoutMs: 20_000, waitingFor: 'restore finished' },
        );

        const restoredChat = await open(`chat-words-${tag}`);
        expect(restoredChat.messages.some(m => textOf(m).includes(`ambergris_${tag}`))).toBe(true);
        const restoredFlow = await flowService.readFlow(`planner-flow-${tag}`, 'restored-harbour');
        expect(restoredFlow?.name).toBe(`Two-Step Planner ${tag}`);
      });

      const summarySidecar = path.join(
        process.env.FLUJO_DATA_DIR!,
        'workspaces',
        'restored-harbour',
        'db',
        'conversation-summaries',
        `chat-words-${tag}.json`,
      );
      expect(existsSync(summarySidecar)).toBe(true);
      activeRelease = undefined;
    },
  },

  {
    what: 'goes back to 3.51.4 after an hour of working in the new version and still finds the chats and records',
    state: '3.51.4 installation worked on in the new version and checked against 3.51.4 disk and route contracts',
    run: async () => {
      const { tag } = await loadRelease('3.51.4', { fresh: true });
      const device = new StandInDevice();
      const page = createChatStore(flujo.api(), device.storage());
      const leavePage = page.start();

      let freshChatId = '';
      let branchedId = '';
      let editedVersionId = '';
      try {
        freshChatId = nextId('hour-new-chat');
        const uploadId = randomUUID();
        const uploadRes = await fetch(
          `/api/chat/attachments/${uploadId}?${new URLSearchParams({ name: 'upgrade-log.txt', type: 'text/plain' })}`,
          { method: 'PUT', body: 'Harbour log after upgrade\n' },
        );
        expect(uploadRes.status).toBe(200);
        const uploaded = (await uploadRes.json()) as FileReference;
        await flujo.api().sendMessage(freshChatId, {
          clientId: 'hn1',
          text: 'Log entry made in the new version',
          files: [uploaded],
          setup: { answerer: { kind: 'ai', id: 'played', name: 'Played OpenAI v3514' }, apps: [], level: 'never' },
          when: 'now',
        });
        await flujo.rest();

        await flujo.api().sendMessage(`chat-words-${tag}`, {
          clientId: 'hw3',
          text: 'Added during the hour in the new version',
          when: 'now',
        });
        await flujo.rest();

        const picSnap = await open(`chat-picture-${tag}`);
        branchedId = nextId('hour-branch');
        await flujo.api().branchChat(`chat-picture-${tag}`, picSnap.messages.at(-1)!.id, branchedId);

        editedVersionId = (await page.sendCorrected(`chat-pinned-${tag}`, 'pn1', {
          text: 'Updated lighthouse watch in new version',
          mentions: {},
          files: [],
        }))!;
        await waitUntil(
          async () => (await open(editedVersionId)).messages.some(m => m.role === 'assistant'),
          { timeoutMs: 15_000, waitingFor: 'edited pinned chat answer' },
        );
        await flujo.rest();

        await flujo.api().sendMessage(`chat-memory-${tag}`, {
          clientId: 'hm2',
          text: 'Note one more watch before returning to 3.51.4',
          when: 'now',
        });
        await personasAtRest();
      } finally {
        leavePage();
      }

      await restartFlujo();

      const wsDb = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', 'default-workspace', 'db');
      for (const id of [freshChatId, `chat-words-${tag}`, branchedId, editedVersionId, `chat-memory-${tag}`]) {
        expect(existsSync(path.join(wsDb, 'conversations', `${id}.json`))).toBe(true);
        expect(existsSync(path.join(wsDb, 'conversation-summaries', `${id}.json`))).toBe(true);
        expect(existsSync(path.join(wsDb, 'conversation-logs', `${id}.jsonl`))).toBe(true);

        const summary = JSON.parse(await fs.readFile(path.join(wsDb, 'conversation-summaries', `${id}.json`), 'utf8')) as {
          id: string;
          title: string;
          createdAt: number;
          updatedAt: number;
        };
        expect(summary.id).toBe(id);
        expect(typeof summary.title).toBe('string');

        const legacyRes = await fetch(`/v1/chat/conversations/${encodeURIComponent(id)}`);
        expect(legacyRes.status).toBe(200);
        const legacyBody = (await legacyRes.json()) as { messages: Array<{ role: string }> };
        expect(legacyBody.messages.length).toBeGreaterThanOrEqual(2);
      }

      await waitUntil(async () => {
        const pagedRes = await fetch('/v1/chat/conversations?paged=1&limit=100');
        const pagedIds = ((await pagedRes.json()) as { items: Array<{ id: string }> }).items.map(i => i.id);
        return [freshChatId, `chat-words-${tag}`, branchedId, editedVersionId].every(id => pagedIds.includes(id));
      }, { waitingFor: 'the list to be read again after the restart' });

      const leasesDir = path.join(wsDb, 'persona-leases');
      for (const file of await fs.readdir(leasesDir)) {
        if (!file.endsWith('.json')) continue;
        LeaseRecord.parse(JSON.parse(await fs.readFile(path.join(leasesDir, file), 'utf8')));
      }
      const workIndexFile = path.join(wsDb, 'persona-work-items.index.json');
      if (existsSync(workIndexFile)) {
        const workIndex = JSON.parse(await fs.readFile(workIndexFile, 'utf8')) as { items?: Record<string, unknown> };
        for (const item of Object.values(workIndex.items ?? {})) {
          WorkRecord.parse(item);
        }
      }
      const workDir = path.join(wsDb, 'persona-work-items');
      if (existsSync(workDir)) {
        for (const sub of await fs.readdir(workDir, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          for (const file of await fs.readdir(path.join(workDir, sub.name))) {
            if (!file.endsWith('.json')) continue;
            WorkRecord.parse(JSON.parse(await fs.readFile(path.join(workDir, sub.name, file), 'utf8')));
          }
        }
      }
      activeRelease = undefined;
    },
  },

  {
    what: 'branches, saves as agent, and answers with a stand-in AI in chained split Quick Chats from an older version',
    state: 'split Quick Chats from 3.30.0',
    run: async () => {
      const { tag } = await loadRelease('3.30.0', { fresh: true });
      const wsDb = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', 'default-workspace', 'db');

      const savedAgent = await flujo.api().saveAsAgent(`chat-split-${tag}`, randomUUID(), `Saved Split ${tag}`);
      expect(savedAgent.name).toBe(`Saved Split ${tag}`);
      const loadedAgent = await flowService.readFlow(savedAgent.id, 'default-workspace');
      expect(loadedAgent?.nodes.some(n => n.type === 'process')).toBe(true);

      const corrFile = path.join(wsDb, 'conversations', `chat-corrected-${tag}.json`);
      const corrJson = JSON.parse(await fs.readFile(corrFile, 'utf8')) as {
        flowSnapshot: { nodes: Array<{ type: string; data: { properties?: Record<string, unknown> } }> };
      };
      for (const node of corrJson.flowSnapshot.nodes) {
        if (node.type === 'process' && node.data.properties) {
          node.data.properties.boundModel = 'gone-old-model';
        }
      }
      await fs.writeFile(corrFile, JSON.stringify(corrJson), 'utf8');

      const chainId = `chat-split-chain-${tag}`;
      const splitRaw = JSON.parse(
        await fs.readFile(path.join(wsDb, 'conversations', `chat-split-${tag}.json`), 'utf8'),
      ) as Record<string, unknown>;
      await fs.writeFile(
        path.join(wsDb, 'conversations', `${chainId}.json`),
        JSON.stringify({
          ...splitRaw,
          conversationId: chainId,
          title: `Chained Split ${tag}`,
          flowId: `quickchat-chat-split-${tag}`,
          messages: [
            { id: 'sp1', role: 'user', timestamp: 1700000100000, content: `Pier watch ${tag}` },
            { id: 'sp2', role: 'assistant', timestamp: 1700000101000, content: 'All clear.' },
          ],
        }),
        'utf8',
      );
      await restartFlujo();

      const branchedAgain = nextId(`split-again-${tag}`);
      await flujo.api().branchChat(chainId, 'sp2', branchedAgain);

      await flujo.api().sendMessage(chainId, {
        clientId: 'chain-1',
        text: `Answer with stand-in in ${chainId}`,
        when: 'now',
      });
      await flujo.rest();
      expect(lastAiHeard(`Answer with stand-in in ${chainId}`)).toContain(`Answer with stand-in in ${chainId}`);

      await flujo.api().deleteChats([`chat-corrected-${tag}`, `chat-split-${tag}`]);
      await flujo.api().deleteForGood([`chat-corrected-${tag}`, `chat-split-${tag}`]);

      await flujo.api().sendMessage(branchedAgain, {
        clientId: 'ba-1',
        text: `Still has copied setup in ${branchedAgain}`,
        when: 'now',
      });
      await flujo.rest();
      expect(lastAiHeard(`Still has copied setup in ${branchedAgain}`)).toContain(`Still has copied setup in ${branchedAgain}`);
      activeRelease = undefined;
    },
  },

  {
    what: 'carries an old browser pin onto a corrected chat version and clears both browser preference keys',
    state: 'corrected chat version pinned in older browser preferences',
    run: async () => {
      const { tag } = await loadRelease('3.30.0', { fresh: true });
      const wsDb = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', 'default-workspace', 'db');

      const setupStore = createChatStore(flujo.api(), new StandInDevice().storage());
      const leaveSetup = setupStore.start();
      let editedId = '';
      try {
        editedId = (await setupStore.sendCorrected(`chat-words-${tag}`, 'w1', {
          text: `Pinned revised harbour question ${tag}`,
          mentions: {},
          files: [],
        }))!;
        await waitUntil(
          async () => (await open(editedId)).messages.some(m => m.role === 'assistant'),
          { timeoutMs: 15_000, waitingFor: 'corrected version for pin test' },
        );
        await flujo.rest();
      } finally {
        leaveSetup();
      }

      await fs.rm(path.join(wsDb, 'conversation-marks'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      (globalThis as { __flujoConversationMarks?: Map<string, unknown> }).__flujoConversationMarks?.clear();
      installStandInDom(flujo.address, {
        'flujo-ui:chat-sidebar:pinned': [editedId],
        'flujo-ui:chat-sidebar:pinned:default-workspace': [editedId],
      });

      const firstPage = createChatStore(flujo.api(), new StandInDevice().storage());
      const leaveFirst = firstPage.start();
      try {
        await waitUntil(
          () => firstPage.getState().rows.get(editedId)?.pinned === true,
          { timeoutMs: 5_000, waitingFor: 'corrected chat version to appear pinned' },
        );
        await waitUntil(
          () =>
            window.localStorage.getItem('flujo-ui:chat-sidebar:pinned') === null
            && window.localStorage.getItem('flujo-ui:chat-sidebar:pinned:default-workspace') === null,
          { timeoutMs: 5_000, waitingFor: 'both legacy pinned localStorage keys to be cleared' },
        );
        await flujo.api().markChats([editedId], { pinned: false });
      } finally {
        leaveFirst();
      }

      const secondPage = createChatStore(flujo.api(), new StandInDevice().storage());
      const leaveSecond = secondPage.start();
      try {
        await waitUntil(() => secondPage.getState().list.loaded, {
          timeoutMs: 10_000,
          waitingFor: 'second page chat list to load',
        });
        expect(secondPage.getState().rows.get(editedId)?.pinned).toBeFalsy();
      } finally {
        leaveSecond();
      }
      activeRelease = undefined;
    },
  },

  {
    what: 'keeps stored flujo:// media links and Responses file parts downloadable and editable on old messages',
    state: 'stored run-resource image and input_file PDF on an older message',
    run: async () => {
      const { tag } = await loadRelease('3.30.0', { fresh: true });
      const chatId = `chat-stored-media-${tag}`;
      const { writeRunResource } = flujo.part<typeof import('@/backend/services/runResources')>(
        'backend/services/runResources',
      );
      const { saveCollectionItem, loadCollectionItem } = flujo.part<typeof import('@/utils/storage/backend')>(
        'utils/storage/backend',
      );
      const stored = await writeRunResource({
        conversationId: chatId,
        name: `chart-${tag}.png`,
        mimeType: 'image/png',
        kind: 'blob',
        data: { base64: TINY_PNG.toString('base64') },
        producedBy: { source: 'user-input' },
      });
      if ('skipped' in stored) throw new Error('Expected run resource to be stored');

      const template = (await loadCollectionItem<Record<string, unknown>>(
        'conversations',
        `chat-picture-${tag}`,
        {},
      ))!;
      await saveCollectionItem('conversations', chatId, {
        ...template,
        conversationId: chatId,
        title: `Stored Media ${tag}`,
        messages: [
          {
            id: 'sm1',
            role: 'user',
            timestamp: 1700000400000,
            content: [
              { type: 'text', text: `Check stored chart ${tag}` },
              { type: 'text', text: `[Attached file "chart-${tag}.png" (PNG image, 90 B)]` },
              { type: 'image_url', image_url: { url: stored.uri } },
              { type: 'text', text: `[Attached file "manifest-${tag}.pdf" (PDF, 440 B)]` },
              {
                type: 'input_file',
                file_data: `data:application/pdf;base64,${TINY_PDF.toString('base64')}`,
              },
            ],
          },
          {
            id: 'sm2',
            role: 'assistant',
            timestamp: 1700000401000,
            content: 'Stored chart and manifest reviewed.',
          },
        ],
      });
      await restartFlujo();

      const snap = await open(chatId);
      const msg = snap.messages.find(m => m.id === 'sm1')!;
      expect(textOf(msg)).toBe(`Check stored chart ${tag}`);
      const files = filesOf(msg);
      expect(files.map(f => f.name)).toEqual([`chart-${tag}.png`, `manifest-${tag}.pdf`]);
      await verifyFilesDownloadable([files[0]], TINY_PNG);
      await verifyFilesDownloadable([files[1]], TINY_PDF);

      const page = createChatStore(flujo.api(), new StandInDevice().storage());
      const leavePage = page.start();
      try {
        const editedId = await page.sendCorrected(chatId, 'sm1', {
          text: `Updated stored chart ${tag}`,
          mentions: {},
          files,
        });
        expect(editedId).toBeTruthy();
        await waitUntil(
          async () => (await open(editedId!)).messages.some(m => m.role === 'assistant'),
          { timeoutMs: 15_000, waitingFor: 'edited stored media answer' },
        );
        await flujo.rest();
        const editedMsg = (await open(editedId!)).messages.find(m => m.role === 'user')!;
        expect(textOf(editedMsg)).toBe(`Updated stored chart ${tag}`);
        const editedFiles = filesOf(editedMsg);
        expect(editedFiles).toHaveLength(2);
        await verifyFilesDownloadable([editedFiles[0]], TINY_PNG);
        await verifyFilesDownloadable([editedFiles[1]], TINY_PDF);
      } finally {
        leavePage();
      }
      activeRelease = undefined;
    },
  },
];

describe('everyday work on data from older FLUJO versions', () => {
  it.each(ROWS)('$what — $state', async ({ run }) => {
    await run();
  });
});
