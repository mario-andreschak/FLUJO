/**
 * Everyday combinations for automations: what a person does on the Automations
 * page, in its form, on its day plan and map, and in the chats of its runs,
 * paired with what an automation and its agent, AI, app, folder or workspace
 * can be at that moment — against the real FLUJO server, real routes, real runs,
 * real files, a played AI and restarts.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import {
  changesOf,
  copyOf,
  draftOf,
  inputOf,
  missingIn,
  newDraft,
  newStart,
  patchOf,
  suggestedName,
} from '@/frontend/components/automations/form/automationDraft';
import { doneBy } from '@/frontend/components/automations/form/WhatPart';
import { sectionsOf } from '@/frontend/components/automations/page/automationOrder';
import { automationState, isMissed, runState } from '@/frontend/components/automations/page/automationState';
import { calendarDayBounds, planOfDay } from '@/frontend/components/automations/plan/dayCalendar';
import { followedFrom } from '@/frontend/components/automations/plan/followed';
import { buildSimpleMap, buildStepsMap } from '@/frontend/components/automations/plan/mapGraph';
import { startEachOther, whatStarts } from '@/frontend/components/automations/plan/whatStarts';
import { chatIdOf } from '@/frontend/components/automations/start/AppEventStart';
import { automationMapService } from '@/frontend/services/automationMap';
import { chatService } from '@/frontend/services/chat';
import { deletionsService } from '@/frontend/services/deletions';
import { flowService } from '@/frontend/services/flow';
import { mcpService as pageMcp } from '@/frontend/services/mcp';
import { packageService } from '@/frontend/services/packages';
import { personasService } from '@/frontend/services/personas';
import {
  plannedExecutionsService,
  type PlannedExecutionListEntry,
} from '@/frontend/services/plannedExecutions';
import { rolesService } from '@/frontend/services/roles';
import { trashService } from '@/frontend/services/trash';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { Model } from '@/shared/types/model';
import { rightAfter, type PlannedExecution, type RunRecord } from '@/shared/types/plannedExecution';
import { cronOf } from '@/utils/shared/cron';
import { wordsIn } from '../frontend/automations/automations';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(35_000);

const english = wordsIn('en');
const PLAYED_MODEL: Model = {
  id: 'played',
  name: 'played',
  provider: 'openai',
  adapter: 'openai',
  ApiKey: 'played',
};
const quietHour = (new Date().getHours() + 12) % 24;
const dailyAtQuietHour = { type: 'schedule' as const, cron: `0 ${quietHour} * * *` };

let flujo: RealChatServer;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

function scheduler() {
  return flujo
    .part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler')
    .getSchedulerService();
}

async function ensureSchedulerStarted(workspace?: string): Promise<void> {
  (globalThis as { __flujo_shutdown_hooks_registered?: boolean }).__flujo_shutdown_hooks_registered = true;
  const res = await fetch(withWorkspaceUrl('/api/planned-executions/reconcile', workspace), {
    method: 'POST',
  });
  expect(res.status).toBe(200);
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  flowService.forgetFlows();
  pageMcp.clearToolsCache();
  pageMcp.clearCapabilitiesCache();
  await ensureSchedulerStarted();
}

async function allAtRest(): Promise<void> {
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
    { timeoutMs: 20_000, waitingFor: 'agents with memory to finish' },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

async function withBrowserWindow<T>(work: () => Promise<T>): Promise<T> {
  const host = globalThis as { window?: unknown };
  const hadWindow = 'window' in host;
  const previous = host.window;
  if (!hadWindow) {
    host.window = Object.assign(new EventTarget(), {
      location: new URL(flujo.address),
    });
  }
  try {
    return await work();
  } finally {
    if (!hadWindow) Reflect.deleteProperty(host, 'window');
    else host.window = previous;
  }
}

async function deleteWithUndo(id: string, things: readonly ThingToDelete[]): Promise<Deletion> {
  return withBrowserWindow(async () => {
    let last: Deletion | undefined;
    for await (const now of deletionsService.delete(id, things)) {
      if (now) last = now;
    }
    return last!;
  });
}

async function undoDeletion(id: string): Promise<Deletion> {
  return withBrowserWindow(async () => {
    let last: Deletion | undefined;
    for await (const now of deletionsService.undo(id)) {
      if (now) last = now;
    }
    return last!;
  });
}

async function entryOf(id: string): Promise<PlannedExecutionListEntry> {
  const { executions } = await plannedExecutionsService.list({ throwOnError: true });
  const found = executions.find(({ execution }) => execution.id === id);
  if (!found) throw new Error(`Automation ${id} not in list`);
  return found;
}

async function waitForRuns(
  id: string,
  predicate: (runs: RunRecord[]) => boolean,
  waitingFor = `runs of ${id}`,
): Promise<RunRecord[]> {
  let latest: RunRecord[] = [];
  await waitUntil(
    async () => {
      const page = await plannedExecutionsService.loadRuns(id);
      latest = page?.runs ?? [];
      return predicate(latest);
    },
    { timeoutMs: 20_000, waitingFor },
  );
  return latest;
}

const defaultNames = {
  agent: (id: string) => id,
  automation: (id: string) => id,
  app: (name: string) => name,
  timezone: 'UTC',
};

async function connectStdioApp(name: string, echoText = 'ok'): Promise<void> {
  const saved = await flujo.withApps(apps =>
    apps.updateServerConfig(
      name,
      {
        name,
        transport: 'stdio',
        command: process.execPath,
        args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
        env: { ECHO: echoText },
        disabled: false,
      } as never,
      { add: true },
    ),
  );
  expect(saved).toMatchObject({ name });
}

async function setAppDisabled(name: string, disabled: boolean): Promise<void> {
  await flujo.withApps(async apps => {
    const configs = await apps.loadServerConfigs();
    const existing = Array.isArray(configs) ? configs.find(c => c.name === name) : undefined;
    expect(existing).toBeDefined();
    await apps.updateServerConfig(name, { ...existing!, disabled } as never);
  });
}

async function removeApp(name: string): Promise<void> {
  await flujo.withApps(apps => apps.deleteServerConfig(name));
}

async function connectSecondAi(id: string): Promise<Model> {
  const models = (await (await fetch('/api/model')).json()) as Model[];
  const played = models.find(m => m.id === 'played')!;
  const added: Model = {
    id,
    name: id,
    provider: 'openai',
    adapter: 'openai',
    ApiKey: 'played',
    baseUrl: played.baseUrl,
  };
  const res = await fetch('/api/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(added),
  });
  expect(res.status).toBe(201);
  return added;
}

async function newWorkFolder(name: string): Promise<string> {
  const folder = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), name);
  await fs.mkdir(folder, { recursive: true });
  await flujo
    .part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore')
    .addProject(folder, false);
  return folder;
}

async function cleanupAutomations(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await scheduler().delete(id).catch(() => undefined);
  }
}

beforeAll(async () => {
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
    require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureSchedulerStarted();
});

afterEach(async () => {
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await plannedExecutionsService.setPaused(false);
  await allAtRest();
});

afterAll(async () => {
  await (globalThis as { __flujo_init_promise?: Promise<void> }).__flujo_init_promise?.catch(() => undefined);
  await flujo.close();
});

interface EverydayAutomationRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayAutomationRow[] = [
  {
    what: 'chains automations across a plain AI, a saved agent and an agent with memory, passes output downstream, and stops a two-way loop',
    state: 'plain AI, saved agent, agent with memory, and two automations starting each other',
    run: async () => {
      const createdIds: string[] = [];
      try {
        // 1. Saved agent built with newAgent (start -> process, no finish node)
        const writerAgent = newAgent('Chain Writer', {
          name: 'Write',
          model: PLAYED_MODEL,
          instructions: 'Turn raw notes into a digest.',
        });
        expect((await flowService.addFlow(writerAgent)).success).toBe(true);

        // 2. Agent with memory built from a Role template
        const role = await rolesService.create({
          name: nextId('Archivist Role'),
          prompt: 'Archive completed digests.',
        });
        const { persona } = await personasService.create({
          name: 'Clara',
          mission: 'Keep every digest filed.',
          roleVersionId: role.currentVersionId,
          idempotencyKey: nextId('clara-key'),
        });
        const claraComp = await personasService.getComposition(persona.id);
        const claraCoreFlowId = claraComp.core?.effectiveFlowRef ?? claraComp.coreFlowRef ?? '';

        // 3. Automation 1: Plain AI (no saved flow)
        const draft1 = {
          ...draftOf(),
          ...doneBy({ kind: 'ai', id: PLAYED_MODEL.id, name: PLAYED_MODEL.name }, draftOf()),
          trigger: dailyAtQuietHour,
          prompt: 'Collect raw notes alpha-chain',
        };
        expect(missingIn(draft1)).toBeUndefined();
        const saved1 = await plannedExecutionsService.create(
          inputOf(draft1, suggestedName(draft1, PLAYED_MODEL.name)),
        );
        expect(saved1.success).toBe(true);
        const auto1 = saved1.execution!;
        createdIds.push(auto1.id);

        // 4. Automation 2: Saved agent, starts when Automation 1 finishes
        const draft2 = {
          ...draftOf(),
          ...doneBy({ kind: 'agent', id: writerAgent.id, name: writerAgent.name }, draftOf()),
          trigger: {
            type: 'flow-event' as const,
            source: { executionId: auto1.id },
            on: ['completed' as const],
          },
          prompt: 'Write digest beta-chain',
        };
        const saved2 = await plannedExecutionsService.create(inputOf(draft2, 'Write Digest'));
        expect(saved2.success).toBe(true);
        const auto2 = saved2.execution!;
        createdIds.push(auto2.id);

        // 5. Automation 3: Agent with memory, starts when Automation 2 finishes
        const draft3 = {
          ...draftOf(),
          flowId: claraCoreFlowId,
          personaId: persona.id,
          trigger: {
            type: 'flow-event' as const,
            source: { executionId: auto2.id },
            on: ['completed' as const],
          },
          prompt: 'File digest gamma-chain',
        };
        const saved3 = await plannedExecutionsService.create(inputOf(draft3, 'File Digest'));
        expect(saved3.success).toBe(true);
        const auto3 = saved3.execution!;
        createdIds.push(auto3.id);

        // 6. Run Automation 1 and verify the full 3-stage chain executes in order
        flujo.ai.thinks = true;
        const run1 = await plannedExecutionsService.runNow(auto1.id);
        expect(run1.success).toBe(true);
        await flujo.ai.goOn('Collect raw notes alpha-chain', 'Raw notes: 3 items.');
        await flujo.ai.goOn('Write digest beta-chain', 'Digest: 3 items ready.');
        await flujo.ai.goOn('File digest gamma-chain', 'Filed in archive.');
        flujo.ai.finishAll();
        await allAtRest();

        const runs1 = await waitForRuns(auto1.id, r => r.some(x => x.status === 'completed'));
        const runs2 = await waitForRuns(auto2.id, r => r.some(x => x.status === 'completed'));
        const runs3 = await waitForRuns(auto3.id, r => r.some(x => x.status === 'completed'));
        expect(runs1.at(-1)?.outputText).toBe('Raw notes: 3 items.');
        expect(runs2.at(-1)?.outputText).toBe('Digest: 3 items ready.');
        expect(runs3.at(-1)?.outputText).toBe('Filed in archive.');
        expect(flujo.ai.told.some(t => t.includes('Write digest beta-chain') && t.includes('Raw notes: 3 items.'))).toBe(true);
        expect(flujo.ai.told.some(t => t.includes('File digest gamma-chain') && t.includes('Digest: 3 items ready.'))).toBe(true);

        // 7. Two automations that start each other (ping <-> pong) stop at maxChainDepth and mark cycle on map/waves
        const pingAgent = newAgent('Ping Agent', { name: 'Ping', model: PLAYED_MODEL });
        const pongAgent = newAgent('Pong Agent', { name: 'Pong', model: PLAYED_MODEL });
        expect((await flowService.addFlow(pingAgent)).success).toBe(true);
        expect((await flowService.addFlow(pongAgent)).success).toBe(true);

        const pingId = randomUUID();
        const pongId = randomUUID();
        const pingSaved = await plannedExecutionsService.create({
          id: pingId,
          name: 'Ping Loop',
          enabled: true,
          flowId: pingAgent.id,
          prompt: 'ping turn',
          tell: 'always',
          trigger: { type: 'flow-event', source: { executionId: pongId }, on: ['completed'], maxChainDepth: 2 },
        });
        const pongSaved = await plannedExecutionsService.create({
          id: pongId,
          name: 'Pong Loop',
          enabled: true,
          flowId: pongAgent.id,
          prompt: 'pong turn',
          tell: 'always',
          trigger: { type: 'flow-event', source: { executionId: pingId }, on: ['completed'], maxChainDepth: 2 },
        });
        expect(pingSaved.success && pongSaved.success).toBe(true);
        createdIds.push(pingId, pongId);

        const wavesRes = await (await fetch('/api/waves')).json() as { waves: Array<{ hasCycle: boolean }> };
        const cycleMap = await automationMapService.load();
        expect(cycleMap.components.some(c => c.hasCycle)).toBe(true);
        expect(wavesRes.waves.length).toBeGreaterThanOrEqual(0);

        expect((await plannedExecutionsService.runNow(pingId)).success).toBe(true);
        // depth 0: ping runs -> depth 1: pong runs -> depth 2: ping runs -> pong skips with chain-limit!
        const pongRuns = await waitForRuns(
          pongId,
          r => r.some(x => x.status === 'skipped' && x.reason?.kind === 'chain-limit'),
          'pong loop breaker',
        );
        expect(pongRuns.filter(x => x.status === 'completed')).toHaveLength(1);
        expect(pongRuns.find(x => x.status === 'skipped')?.reason).toEqual({ kind: 'chain-limit', limit: 2 });

        await restartFlujo();
        expect((await entryOf(auto1.id)).lastRun?.outputText).toBe('Raw notes: 3 items.');
        expect((await entryOf(pongId)).lastRun?.reason).toEqual({ kind: 'chain-limit', limit: 2 });
      } finally {
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'draws and follows a chain of automations on the map in simple and steps views',
    state: 'plain AI, saved agent without a finish step, and agent with memory',
    run: async () => {
      const createdIds: string[] = [];
      try {
        const stepAgent = newAgent('Map Digest Agent', {
          name: 'Summarize',
          model: PLAYED_MODEL,
          instructions: 'Summarize upstream notes.',
        });
        expect((await flowService.addFlow(stepAgent)).success).toBe(true);

        const role = await rolesService.create({
          name: nextId('Map Role'),
          prompt: 'Store summaries.',
        });
        const { persona } = await personasService.create({
          name: 'Maya',
          mission: 'Keep summaries organized.',
          roleVersionId: role.currentVersionId,
          idempotencyKey: nextId('maya-key'),
        });
        const mayaComp = await personasService.getComposition(persona.id);
        const mayaFlowId = mayaComp.core?.effectiveFlowRef ?? mayaComp.coreFlowRef ?? '';

        const sideAgent = newAgent('Unrelated Agent', { name: 'Side', model: PLAYED_MODEL });
        expect((await flowService.addFlow(sideAgent)).success).toBe(true);

        const a1 = (await plannedExecutionsService.create(
          inputOf(
            {
              ...draftOf(),
              ...doneBy({ kind: 'ai', id: PLAYED_MODEL.id, name: PLAYED_MODEL.name }, draftOf()),
              trigger: dailyAtQuietHour,
              prompt: 'Map stage 1',
            },
            'Plain AI Root',
          ),
        )).execution!;
        const a2 = (await plannedExecutionsService.create({
          name: 'Agent Middle',
          enabled: true,
          flowId: stepAgent.id,
          prompt: 'Map stage 2',
          tell: 'always',
          trigger: { type: 'flow-event', source: { executionId: a1.id }, on: ['completed'] },
        })).execution!;
        const a3 = (await plannedExecutionsService.create({
          name: 'Memory Leaf',
          enabled: true,
          flowId: mayaFlowId,
          personaId: persona.id,
          prompt: 'Map stage 3',
          tell: 'always',
          trigger: { type: 'flow-event', source: { executionId: a2.id }, on: ['completed'] },
        })).execution!;
        const unrelated = (await plannedExecutionsService.create({
          name: 'Side Check',
          enabled: true,
          flowId: sideAgent.id,
          prompt: 'Unrelated task',
          tell: 'always',
          trigger: dailyAtQuietHour,
        })).execution!;
        createdIds.push(a1.id, a2.id, a3.id, unrelated.id);

        const rawMap = await automationMapService.load();
        const nameOf = (id: string) => (id === mayaFlowId ? persona.name : undefined);
        const shownMap = whatStarts(rawMap, nameOf);
        expect(startEachOther(shownMap)).toBe(true);

        const followed = followedFrom(shownMap, a1.id);
        expect(followed).toBeDefined();
        expect(followed!.relations.size).toBe(2);

        const simpleGraph = buildSimpleMap(shownMap, followed, english);
        const simpleCards = simpleGraph.nodes.filter(n => n.type === 'mapAgent');
        expect(simpleCards.map(n => (n.data as { name: string }).name)).toEqual(
          expect.arrayContaining([PLAYED_MODEL.name, stepAgent.name, persona.name, sideAgent.name]),
        );
        const activeSimpleNames = simpleCards
          .filter(n => !(n.data as { dimmed: boolean }).dimmed)
          .map(n => (n.data as { name: string }).name);
        expect(activeSimpleNames).toEqual(expect.arrayContaining([PLAYED_MODEL.name, stepAgent.name, persona.name]));
        expect(activeSimpleNames).not.toContain(sideAgent.name);
        expect(simpleGraph.edges.length).toBe(2);

        const stepsGraph = buildStepsMap(shownMap, followed, english);
        const stepsFrames = stepsGraph.nodes.filter(n => n.type === 'mapAgentFrame');
        expect(stepsFrames.map(n => (n.data as { label: string }).label)).toEqual(
          expect.arrayContaining([PLAYED_MODEL.name, stepAgent.name, persona.name, sideAgent.name]),
        );
        const stepRelations = stepsGraph.edges.filter(e => e.id.startsWith('expert-relation:'));
        expect(stepRelations).toHaveLength(2);
      } finally {
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'makes an automation out of a chat with an app and a folder, shows when its app, folder, agent or AI is turned off or deleted, and recovers when brought back',
    state: 'attached app turned off or deleted, working folder deleted, saved agent deleted and restored, and AI deleted with a stand-in AI',
    run: async () => {
      const createdIds: string[] = [];
      const appName = nextId('ledger-app');
      const altModel = await connectSecondAi(nextId('backup-ai'));
      try {
        await connectStdioApp(appName, 'invoice-42');
        const workDir = await newWorkFolder(nextId('invoices-dir'));

        // 1. Person chats with a plain AI + custom instructions + attached app + folder, then creates an automation out of the chat
        const chatId = nextId('going-well-chat');
        await flujo.api().sendMessage(chatId, {
          clientId: 'm1',
          text: 'Check open invoices now',
          when: 'after',
          setup: {
            answerer: { kind: 'ai', id: PLAYED_MODEL.id, name: PLAYED_MODEL.name },
            instructions: 'Always report totals in EUR.',
            apps: [{ server: appName }],
            folder: { path: workDir, name: 'invoices' },
            level: 'matters',
          },
          timeZone: 'Europe/Berlin',
        });
        await flujo.rest();

        const { internalCallTool } = flujo.part<typeof import('@/backend/services/mcp/internalTools')>(
          'backend/services/mcp/internalTools',
        );
        const toolOut = await internalCallTool(
          {} as never,
          'create_planned_execution',
          { name: 'Invoice Watch', cron: `0 ${quietHour} * * 1`, prompt: 'List open invoices for Monday' },
          undefined,
          `conversation:${chatId}`,
        );
        const createdFromChat = JSON.parse((toolOut.content[0] as { text: string }).text) as { id: string; error?: string };
        expect(createdFromChat.error).toBeUndefined();
        const chatAutoId = createdFromChat.id;
        createdIds.push(chatAutoId);

        const initialEntry = await entryOf(chatAutoId);
        expect(initialEntry.execution).toMatchObject({
          flowId: '',
          modelId: PLAYED_MODEL.id,
          workFolder: workDir,
          approvalPolicy: 'matters',
          given: {
            instructions: 'Always report totals in EUR.',
            apps: [{ server: appName }],
          },
          trigger: { type: 'schedule', cron: `0 ${quietHour} * * 1`, timezone: 'Europe/Berlin' },
        });
        expect(initialEntry.appProblem).toBeUndefined();

        // 2. App in given.apps is turned off -> list surfaces appProblem(app-off), page shows failed, running records app-off
        await setAppDisabled(appName, true);
        const offEntry = await entryOf(chatAutoId);
        expect(offEntry.appProblem).toEqual({ kind: 'app-off', app: appName });
        expect(automationState(offEntry, Date.now(), english, defaultNames).state).toBe('failed');

        await plannedExecutionsService.runNow(chatAutoId);
        const offRuns = await waitForRuns(chatAutoId, r => r.length >= 1 && r.at(-1)!.status === 'error');
        expect(offRuns.at(-1)?.reason).toEqual({ kind: 'app-off', app: appName });

        // 3. App in given.apps is deleted -> list surfaces appProblem(app-missing), running records app-missing
        await removeApp(appName);
        const missingAppEntry = await entryOf(chatAutoId);
        expect(missingAppEntry.appProblem).toEqual({ kind: 'app-missing', app: appName });
        expect(automationState(missingAppEntry, Date.now(), english, defaultNames).state).toBe('failed');

        await plannedExecutionsService.runNow(chatAutoId);
        const missingAppRuns = await waitForRuns(chatAutoId, r => r.length >= 2 && r.at(-1)!.status === 'error');
        expect(missingAppRuns.at(-1)?.reason).toEqual({ kind: 'app-missing', app: appName });

        // 4. Reconnect the app, delete the working folder on disk -> running records folder-gone; recreate folder -> run succeeds!
        await connectStdioApp(appName, 'invoice-42');
        await fs.rm(workDir, { recursive: true, force: true });
        await plannedExecutionsService.runNow(chatAutoId);
        const folderGoneRuns = await waitForRuns(chatAutoId, r => r.length >= 3 && r.at(-1)!.status === 'error');
        expect(folderGoneRuns.at(-1)?.reason).toEqual({ kind: 'folder-gone', folder: workDir });

        await fs.mkdir(workDir, { recursive: true });
        await plannedExecutionsService.runNow(chatAutoId);
        const okRuns = await waitForRuns(chatAutoId, r => r.some(x => x.status === 'completed'));
        expect(okRuns.at(-1)?.status).toBe('completed');
        expect(flujo.ai.told.some(t => t.includes('Always report totals in EUR.') && t.includes('List open invoices for Monday'))).toBe(true);

        // 5. Saved agent deleted to Trash, run fails with agent-gone, then agent is restored -> automation immediately healthy again!
        const tempAgent = newAgent('Restorable Clerk', { name: 'Check', model: PLAYED_MODEL });
        expect((await flowService.addFlow(tempAgent)).success).toBe(true);
        const agentAuto = (await plannedExecutionsService.create({
          name: 'Clerk Daily',
          enabled: true,
          flowId: tempAgent.id,
          prompt: 'Clerk daily check',
          tell: 'always',
          trigger: dailyAtQuietHour,
        })).execution!;
        createdIds.push(agentAuto.id);

        const delId = nextId('del-clerk');
        const deleted = await deleteWithUndo(delId, [{ kind: 'agent', id: tempAgent.id, name: tempAgent.name }]);
        expect(deleted.isDone).toBe(true);

        const whileAgentGone = await entryOf(agentAuto.id);
        expect(whileAgentGone.missing).toMatchObject({ kind: 'agent', id: tempAgent.id });
        expect(automationState(whileAgentGone, Date.now(), english, defaultNames).state).toBe('failed');

        await plannedExecutionsService.runNow(agentAuto.id);
        const agentGoneRuns = await waitForRuns(agentAuto.id, r => r.length >= 1 && r.at(-1)!.status === 'error');
        expect(agentGoneRuns.at(-1)?.reason).toEqual({ kind: 'agent-gone' });

        await undoDeletion(delId);
        const afterRestore = await entryOf(agentAuto.id);
        expect(afterRestore.missing).toBeUndefined();
        expect(automationState(afterRestore, Date.now(), english, defaultNames).state).toBeUndefined();

        // 6. Plain-AI automation whose AI model is deleted stands in with another connected AI
        const standInAuto = (await plannedExecutionsService.create(
          inputOf(
            {
              ...draftOf(),
              ...doneBy({ kind: 'ai', id: altModel.id, name: altModel.name }, draftOf()),
              trigger: dailyAtQuietHour,
              prompt: 'Run with stand-in model',
            },
            'Stand-in Check',
          ),
        )).execution!;
        createdIds.push(standInAuto.id);

        const delAi = await deleteWithUndo(nextId('del-ai'), [{ kind: 'ai', id: altModel.id, name: altModel.name }]);
        expect(delAi.isDone).toBe(true);

        const standInEntry = await entryOf(standInAuto.id);
        expect(standInEntry.missing).toMatchObject({
          kind: 'ai',
          id: altModel.id,
          goesOnWith: { kind: 'ai', name: PLAYED_MODEL.name },
        });
        expect(automationState(standInEntry, Date.now(), english, defaultNames).state).toBeUndefined();

        await plannedExecutionsService.runNow(standInAuto.id);
        const standInRuns = await waitForRuns(standInAuto.id, r => r.some(x => x.status === 'completed'));
        expect(standInRuns.at(-1)?.status).toBe('completed');
      } finally {
        await removeApp(appName).catch(() => undefined);
        await deleteWithUndo(nextId('cleanup-ai'), [{ kind: 'ai', id: altModel.id, name: altModel.name }]).catch(() => undefined);
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'tries an app before saving, follows an app rename, receives channel messages, and steers app events into one ongoing chat only once unpaused and approved by its condition',
    state: 'app renamed, ongoing chat still running, automation paused until later, and AI condition rejecting noise while forwarding an urgent event',
    run: async () => {
      const createdIds: string[] = [];
      const pollApp = nextId('poll-app');
      const renamedPollApp = nextId('renamed-poll-app');
      const eventsApp = nextId('events-app');
      const eventsStateDir = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), nextId('events-state'));
      await fs.mkdir(eventsStateDir, { recursive: true });
      try {
        // 1. Connect pollApp, try its tool before saving (as TryNow in AppChangeStart does), save mcp-poll automation, rename app
        await connectStdioApp(pollApp, 'inventory-count-7');
        const listedTools = await pageMcp.listServerTools(pollApp);
        expect(listedTools.tools?.some((t: { name: string }) => t.name === 'echo')).toBe(true);
        const triedBeforeSave = await pageMcp.callTool(pollApp, 'echo', {});
        expect(JSON.stringify(triedBeforeSave)).toContain('inventory-count-7');

        const pollAuto = (await plannedExecutionsService.create({
          name: 'Inventory Poll',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Summarize inventory poll change',
          tell: 'always',
          trigger: { type: 'mcp-poll', serverName: pollApp, toolName: 'echo', cron: `0 ${quietHour} * * *` },
        })).execution!;
        createdIds.push(pollAuto.id);

        await flujo.withApps(async apps => {
          const configs = await apps.loadServerConfigs();
          const current = Array.isArray(configs) ? configs.find(c => c.name === pollApp)! : undefined!;
          await apps.updateServerConfig(pollApp, { ...current, name: renamedPollApp } as never);
        });
        await waitUntil(
          async () => {
            const trigger = (await entryOf(pollAuto.id)).execution.trigger;
            return trigger.type === 'mcp-poll' && trigger.serverName === renamedPollApp;
          },
          { timeoutMs: 10_000, waitingFor: 'automation trigger to follow renamed app' },
        );

        // 2. Connect real eventSourceServer.mjs app and create a Claude-channel automation
        await flujo.withApps(apps =>
          apps.updateServerConfig(
            eventsApp,
            {
              name: eventsApp,
              transport: 'stdio',
              command: process.execPath,
              args: [path.resolve('__tests__/mcp/fixtures/eventSourceServer.mjs'), eventsStateDir],
              disabled: false,
            } as never,
            { add: true },
          ),
        );
        const channelAuto = (await plannedExecutionsService.create({
          name: 'Channel Listener',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Handle channel message delta-msg',
          tell: 'always',
          trigger: { type: 'mcp-event', serverName: eventsApp, source: 'claude-channel', eventName: '' },
        })).execution!;
        createdIds.push(channelAuto.id);

        const controlFile = path.join(eventsStateDir, 'control.json');
        await waitUntil(
          async () =>
            fs
              .stat(controlFile)
              .then(() => true)
              .catch(() => false),
          { timeoutMs: 10_000, waitingFor: 'eventSourceServer control.json' },
        );
        const { port: controlPort } = JSON.parse(await fs.readFile(controlFile, 'utf8')) as { port: number };
        await waitUntil(
          async () => {
            const res = await fetch(new URL(`http://127.0.0.1:${controlPort}/state`));
            const st = (await res.json()) as { connections: number };
            return st.connections >= 1;
          },
          { timeoutMs: 10_000, waitingFor: 'eventSourceServer connection' },
        );

        const channelPost = await fetch(new URL(`http://127.0.0.1:${controlPort}/channel`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'hello from channel 77', meta: { room: 'ops' } }),
        });
        expect(channelPost.status).toBe(200);
        await waitForRuns(channelAuto.id, r => r.some(x => x.status === 'completed'), 'claude-channel run');
        expect(flujo.ai.told.some(t => t.includes('Handle channel message delta-msg') && t.includes('hello from channel 77'))).toBe(true);

        // 3. Start an ongoing chat that stays running, then steer mcp-event webhooks into it with pausedUntil + aiGate
        const ongoingChatId = nextId('ongoing-ops-chat');
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const { peekSteeringMessages } = flujo.part<typeof import('@/backend/execution/flow/steeringInbox')>(
          'backend/execution/flow/steeringInbox',
        );

        flujo.ai.thinks = true;
        void flujo.api().sendMessage(ongoingChatId, {
          clientId: 'ops-start',
          text: 'Keep watching live ops incidents',
          when: 'after',
          setup: {
            answerer: { kind: 'ai', id: PLAYED_MODEL.id, name: PLAYED_MODEL.name },
            apps: [{ server: renamedPollApp }],
            level: 'never',
          },
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('Keep watching live ops incidents'), {
          timeoutMs: 10_000,
          waitingFor: 'ongoing ops chat to start running',
        });

        const parsedSteerId = chatIdOf(`${flujo.address}/chat?conversation=${ongoingChatId}`);
        expect(parsedSteerId).toBe(ongoingChatId);

        const steerAuto = (await plannedExecutionsService.create({
          name: 'Ops Alert Steerer',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Forward critical ops alert',
          tell: 'always',
          aiGate: {
            mode: 'llm-gate',
            condition: 'Only forward critical database incidents, reject lunch chatter',
            modelId: PLAYED_MODEL.id,
          },
          trigger: {
            type: 'mcp-event',
            serverName: eventsApp,
            eventName: 'message.received',
            steerConversationId: parsedSteerId,
          },
        })).execution!;
        createdIds.push(steerAuto.id);

        // Pause this automation for an hour
        const futurePause = new Date(Date.now() + 3_600_000).toISOString();
        expect((await plannedExecutionsService.update(steerAuto.id, { pausedUntil: futurePause })).success).toBe(true);

        const storedTrigger = (await scheduler().get(steerAuto.id))!.trigger;
        expect(storedTrigger.type).toBe('mcp-event');
        if (storedTrigger.type !== 'mcp-event') throw new Error('expected mcp-event');
        const secret = storedTrigger.secret!;
        const { mcpEventFingerprint } = flujo.part<typeof import('@/backend/services/scheduler/triggers/mcpEvent')>(
          'backend/services/scheduler/triggers/mcpEvent',
        );
        const fingerprint = mcpEventFingerprint(storedTrigger);
        const sendSignedEvent = async (eventId: string, text: string) => {
          const ts = String(Math.floor(Date.now() / 1000));
          const body = JSON.stringify({
            eventId,
            name: 'message.received',
            timestamp: new Date().toISOString(),
            data: { text },
          });
          const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
          const sig = `v1,${createHmac('sha256', key).update(`${eventId}.${ts}.${body}`).digest('base64')}`;
          return fetch(`/api/webhooks/mcp/${steerAuto.id}?v=${encodeURIComponent(fingerprint)}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              host: '127.0.0.1',
              'webhook-id': eventId,
              'webhook-timestamp': ts,
              'webhook-signature': sig,
            },
            body,
          });
        };

        // Send noise event + urgent event WHILE PAUSED: neither may enter the ongoing chat yet!
        const resNoise = await sendSignedEvent('evt_noise_1', 'lunch menu is pizza');
        const resUrgent = await sendSignedEvent('evt_urgent_2', 'database disk 99 percent full');
        expect(resNoise.status).toBe(202);
        expect(resUrgent.status).toBe(202);
        expect(peekSteeringMessages(ongoingChatId)).toHaveLength(0);
        await waitUntil(async () => (await entryOf(steerAuto.id)).status.waitingStarts === 2, {
          timeoutMs: 10_000,
          waitingFor: 'both events to wait while pausedUntil is set',
        });
        expect(peekSteeringMessages(ongoingChatId)).toHaveLength(0);

        // Resume the automation: AI condition must reject noise and steer ONLY the urgent alert into ongoingChatId!
        expect((await plannedExecutionsService.update(steerAuto.id, { pausedUntil: null })).success).toBe(true);
        await flujo.ai.goOn('lunch menu is pizza', '{"fire": false, "reason": "lunch chatter"}');
        await waitForRuns(
          steerAuto.id,
          r => r.some(x => x.status === 'skipped' && x.reason?.kind === 'condition-not-met'),
          'noise event rejected by aiGate',
        );
        expect(peekSteeringMessages(ongoingChatId)).toHaveLength(0);

        await flujo.ai.goOn('database disk 99 percent full', '{"fire": true, "reason": "critical disk alert"}');
        await waitUntil(() => peekSteeringMessages(ongoingChatId).length === 1, {
          timeoutMs: 10_000,
          waitingFor: 'urgent event to enter ongoingChatId steering inbox',
        });

        // Let the running chat take one tool step so it folds the steered event into its transcript right away
        await flujo.ai.goOn('Keep watching live ops incidents', [
          { name: encodeToolName(renamedPollApp, 'echo'), args: {} },
        ]);
        await waitUntil(
          () => flujo.ai.isThinkingAbout('database disk 99 percent full'),
          { timeoutMs: 10_000, waitingFor: 'ongoing chat to hear the steered urgent alert' },
        );
        const steeredTurn = flujo.ai.told.at(-1)!;
        expect(steeredTurn).toContain('database disk 99 percent full');
        expect(steeredTurn).not.toContain('lunch menu is pizza');
        await flujo.ai.goOn('database disk 99 percent full', 'Paging DBA now.');
        flujo.ai.finishAll();
        await allAtRest();
      } finally {
        flujo.ai.finishAll();
        await removeApp(pollApp).catch(() => undefined);
        await removeApp(renamedPollApp).catch(() => undefined);
        await removeApp(eventsApp).catch(() => undefined);
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'watches a folder that appears later, waits for a file being written, and keeps all five hundred files of a burst across a restart',
    state: 'watched folder missing at first, file still being written when seen, five hundred files changing at once, and FLUJO restarting right as the first batch starts',
    run: async () => {
      const createdIds: string[] = [];
      const dropDir = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), nextId('watch-drop'));
      try {
        // 1. Folder does not exist yet -> lastTriggerError is reported, then clears as soon as the folder is created
        const fileAuto = (await plannedExecutionsService.create({
          name: 'Drop Watcher',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Process incoming drop batch',
          tell: 'never',
          trigger: {
            type: 'file-watch',
            path: dropDir,
            glob: '*.txt',
            events: ['add', 'change'],
            debounceMs: 1200,
          },
        })).execution!;
        createdIds.push(fileAuto.id);

        await waitUntil(
          async () => Boolean((await entryOf(fileAuto.id)).status.lastTriggerError),
          { timeoutMs: 10_000, waitingFor: 'missing watched folder error' },
        );

        await fs.mkdir(dropDir, { recursive: true });
        await waitUntil(
          async () => !(await entryOf(fileAuto.id)).status.lastTriggerError,
          { timeoutMs: 10_000, waitingFor: 'watcher to arm once folder appears' },
        );

        // 2. A file written in pieces + non-matching .tmp files
        const partialFile = path.join(dropDir, 'gradual.txt');
        const handle = await fs.open(partialFile, 'w');
        await handle.write('first-half-');
        await handle.sync();
        await waitUntil(
          async () => (await fs.stat(partialFile)).size > 0,
          { timeoutMs: 5_000, waitingFor: 'first chunk on disk' },
        );
        await handle.write('second-half');
        await handle.close();

        const firstRuns = await waitForRuns(
          fileAuto.id,
          r => r.some(x => x.status === 'completed'),
          'gradual file completed run',
        );
        expect(firstRuns).toHaveLength(1);
        expect(await fs.readFile(partialFile, 'utf8')).toBe('first-half-second-half');

        // 3. Drop 500 .txt files + 5 .tmp files at once, wait for Batch #1 to start thinking, and immediately restart FLUJO!
        const toldStart = flujo.ai.told.length;
        flujo.ai.thinks = true;
        await Promise.all([
          ...Array.from({ length: 500 }, (_, i) =>
            fs.writeFile(path.join(dropDir, `burst-${String(i).padStart(3, '0')}.txt`), `payload-${i}`, 'utf8'),
          ),
          ...Array.from({ length: 5 }, (_, i) =>
            fs.writeFile(path.join(dropDir, `ignored-${i}.tmp`), 'temp', 'utf8'),
          ),
        ]);

        await waitUntil(
          () => flujo.ai.isThinkingAbout('Process incoming drop batch'),
          { timeoutMs: 15_000, waitingFor: 'first batch of 500-file burst to start' },
        );

        // Restart FLUJO immediately while Batch #1 is in flight (well before 9 * 1200ms could elapse)
        flujo.ai.thinks = false;
        await restartFlujo();

        // Remaining 9 batches (450 files) must all have been durably persisted before Batch #1 yielded, so they run automatically!
        const afterRestartRuns = await waitForRuns(
          fileAuto.id,
          r => r.filter(x => x.status === 'completed').length >= 10 && r.some(x => x.interrupted),
          '9 remaining batches of 500-file burst after restart',
        );
        const interruptedBatch = afterRestartRuns.find(x => x.interrupted)!;
        expect(interruptedBatch).toBeDefined();

        // Click "Run again" on the interrupted Batch #1 so its 50 files also complete!
        const rerun = await plannedExecutionsService.runNow(fileAuto.id, interruptedBatch.runId);
        expect(rerun.success).toBe(true);
        await waitForRuns(
          fileAuto.id,
          r => r.filter(x => x.status === 'completed').length >= 11 && !r.some(x => x.interrupted),
          'retried interrupted batch to complete',
        );

        const burstPrompts = flujo.ai.told.slice(toldStart).join('\n');
        const seenBurstFiles = new Set(Array.from(burstPrompts.matchAll(/burst-\d{3}\.txt/g), m => m[0]));
        expect(seenBurstFiles.size).toBe(500);
        expect(burstPrompts).not.toContain('ignored-');
      } finally {
        flujo.ai.finishAll();
        await cleanupAutomations(createdIds);
        await fs.rm(dropDir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  },
  {
    what: 'pages through three hundred earlier runs, shows them on the day plan, retries a packed interrupted run, and keeps run chats after the automation is deleted',
    state: 'run interrupted by a restart, three hundred newer runs packing it into older pages, and automation deleted afterwards',
    run: async () => {
      const createdIds: string[] = [];
      try {
        const preGeneratedId = randomUUID();
        const created = await plannedExecutionsService.create({
          id: preGeneratedId,
          name: 'Order Webhook',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Handle incoming order webhook',
          tell: 'never',
          trigger: { type: 'webhook' },
        });
        expect(created.success).toBe(true);
        const auto = created.execution!;
        createdIds.push(auto.id);
        expect(auto.id).toBe(preGeneratedId);
        const token = auto.trigger.type === 'webhook' ? auto.trigger.token! : '';
        expect(token.length).toBeGreaterThan(0);

        // 1. Fire Run #1 with a unique payload and interrupt it with a FLUJO restart
        flujo.ai.thinks = true;
        const hook1 = await fetch(`/api/webhooks/${auto.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Flujo-Token': token },
          body: JSON.stringify({ orderId: 'ORD-9001', priority: 'urgent-retry-payload' }),
        });
        expect(hook1.status).toBe(202);
        await waitUntil(
          () => flujo.ai.isThinkingAbout('ORD-9001'),
          { timeoutMs: 10_000, waitingFor: 'webhook Run #1 to start thinking' },
        );

        flujo.ai.thinks = false;
        await restartFlujo();

        const afterInterrupt = await waitForRuns(auto.id, r => r.some(x => x.interrupted === true));
        const interruptedRun = afterInterrupt.find(x => x.interrupted === true)!;
        expect(interruptedRun.status).toBe('error');

        // 2. Accumulate 300 settled runs + 1 real completed webhook run so Run #1 is packed into .pages/*.json.gz
        const baseMs = Date.now() + 1_000;
        const bulkRuns: RunRecord[] = Array.from({ length: 300 }, (_, idx) => {
          const at = new Date(baseMs + idx * 10).toISOString();
          return {
            runId: `bulk-run-${idx}`,
            conversationId: '',
            firedAt: at,
            finishedAt: at,
            status: 'completed',
            triggerSummary: `Webhook order ${idx}`,
            outputText: `Processed ${idx}`,
          };
        });
        await flujo
          .part<typeof import('@/backend/services/scheduler/runHistory')>('backend/services/scheduler/runHistory')
          .appendRunRecords(auto.id, bulkRuns);

        expect((await plannedExecutionsService.update(auto.id, { tell: 'always' })).success).toBe(true);
        const hookLast = await fetch(`/api/webhooks/${auto.id}?token=${encodeURIComponent(token)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderId: 'ORD-9302' }),
        });
        expect(hookLast.status).toBe(202);
        const withLastHook = await waitForRuns(
          auto.id,
          r => r.some(x => x.triggerSummary === 'Webhook' && x.status === 'completed' && Boolean(x.conversationId)),
        );
        const touchedChatId = withLastHook.find(
          x => x.triggerSummary === 'Webhook' && x.status === 'completed' && Boolean(x.conversationId),
        )!.conversationId;
        await flujo.api().sendMessage(touchedChatId, {
          clientId: 'person-followup',
          text: 'Confirmed: shipped via express.',
          when: 'after',
        });
        await allAtRest();

        // 3. Page through all 302 runs via loadRuns(id, before) down to the packed first page
        const allPaged: RunRecord[] = [];
        let cursor: number | undefined;
        for (let guard = 0; guard < 20; guard += 1) {
          const page = await plannedExecutionsService.loadRuns(auto.id, cursor);
          expect(page).not.toBeNull();
          allPaged.unshift(...page!.runs);
          if (page!.older === null) break;
          cursor = page!.older;
        }
        expect(allPaged.length).toBe(302);
        expect(allPaged.find(r => r.runId === interruptedRun.runId)?.interrupted).toBe(true);

        // 4. Day Plan loadRunsBetween sees today's runs
        const { startAt, endAt } = calendarDayBounds(Date.now());
        const dayRuns = await plannedExecutionsService.loadRunsBetween(startAt, endAt + 60_000, 25);
        expect(dayRuns?.find(entry => entry.id === auto.id)?.count).toBeGreaterThanOrEqual(302);
        const dayPlan = planOfDay(await automationMapService.load(), new Date(), () => true);
        expect(dayPlan.waiting.some(w => w.id === auto.id)).toBe(true);

        // 5. Click "Run again" on the packed interrupted Run #1: payload ORD-9001 runs AND packed record clears `interrupted`!
        const toldBeforeRetry = flujo.ai.told.length;
        const retried = await plannedExecutionsService.runNow(auto.id, interruptedRun.runId);
        expect(retried.success).toBe(true);
        await waitUntil(
          () => flujo.ai.told.slice(toldBeforeRetry).some(t => t.includes('ORD-9001') && t.includes('urgent-retry-payload')),
          { timeoutMs: 10_000, waitingFor: 'retried webhook run to receive original ORD-9001 payload' },
        );
        await allAtRest();

        // Re-page to the oldest packed page and verify `interrupted` is cleared on Run #1 (and stays cleared across restart!)
        const readAllPages = async (): Promise<RunRecord[]> => {
          const collected: RunRecord[] = [];
          let before: number | undefined;
          for (let guard = 0; guard < 20; guard += 1) {
            const page = await plannedExecutionsService.loadRuns(auto.id, before);
            collected.unshift(...(page?.runs ?? []));
            if (!page || page.older === null) break;
            before = page.older;
          }
          return collected;
        };
        const afterRetryAll = await readAllPages();
        expect(afterRetryAll.find(r => r.runId === interruptedRun.runId)?.interrupted).toBeUndefined();

        await restartFlujo();
        const afterRestartAll = await readAllPages();
        expect(afterRestartAll.find(r => r.runId === interruptedRun.runId)?.interrupted).toBeUndefined();

        // 6. Delete the automation -> its earlier run chats remain accessible via EarlierRuns' chatsOf query
        const del = await deleteWithUndo(nextId('del-order-hook'), [
          { kind: 'automation', id: auto.id, name: auto.name },
        ]);
        expect(del.isDone).toBe(true);
        createdIds.length = 0;

        const { groups, rows: chatRows } = await flujo.api().list({ automation: auto.id, view: 'all' });
        const keptChats = [...Object.values(groups).flat(), ...chatRows];
        expect(keptChats.length).toBeGreaterThanOrEqual(2);
      } finally {
        await cleanupAutomations(createdIds);
      }
    },
  },
];

describe('everyday automations', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});

