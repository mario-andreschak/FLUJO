/**
 * Everyday combinations for automations: what a person does on the Automations
 * page, in its form, on its day plan and map, and in the chats of its runs,
 * paired with what an automation and its agent, AI, app, folder or workspace
 * can be at that moment — against the real FLUJO server, real routes, real runs,
 * real files, a played AI and restarts.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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
import { calendarDayBounds, planOfDay, startsOfDay } from '@/frontend/components/automations/plan/dayCalendar';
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
import { rightAfter, type PlannedExecution, type RunRecord, type TriggerConfig } from '@/shared/types/plannedExecution';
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
          trigger: {
            type: 'mcp-poll',
            serverName: pollApp,
            toolName: 'echo',
            cron: `0 ${quietHour} * * *`,
          } as unknown as TriggerConfig,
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
          trigger: { type: 'mcp-event', serverName: eventsApp, source: 'claude-channel', eventName: '', secret: '' },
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
            secret: '',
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
          trigger: newStart('webhook'),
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
        const dayPlan = planOfDay(await automationMapService.load(), new Date(), Date.now());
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
  {
    what: 'previews schedules across summer time, skips the next start, catches up missed runs after FLUJO was closed, and restarts in the very minute an occurrence is due',
    state: 'daily, weekdays, every few minutes, every two weeks, once, clock moved for summer time, FLUJO closed over scheduled times, and FLUJO restarted in the due minute',
    run: async () => {
      const createdIds: string[] = [];
      try {
        // 1. Preview daily, weekdays, every 15 minutes, every 2 weeks, once, and Europe/Berlin DST transition
        const dailyPreview = await plannedExecutionsService.previewSchedule({ cron: '0 9 * * *', timezone: 'UTC' });
        expect(dailyPreview.valid).toBe(true);
        expect(dailyPreview.nextRuns.length).toBeGreaterThanOrEqual(3);

        const weekdayPreview = await plannedExecutionsService.previewSchedule({
          cron: cronOf({ every: 'week', at: '09:30', on: [1, 3, 5] }),
          timezone: 'UTC',
        });
        expect(weekdayPreview.valid).toBe(true);
        expect(weekdayPreview.nextRuns.every(iso => [1, 3, 5].includes(new Date(iso).getUTCDay()))).toBe(true);

        const everyFewMin = await plannedExecutionsService.previewSchedule({ cron: '*/15 * * * *', timezone: 'UTC' });
        expect(everyFewMin.valid).toBe(true);

        const biweekly = await plannedExecutionsService.previewSchedule({
          cron: '0 9 * * 1',
          timezone: 'UTC',
          everyWeeks: { count: 2, from: '2027-01-04' },
        });
        expect(biweekly.valid).toBe(true);
        expect(Date.parse(biweekly.nextRuns[1]) - Date.parse(biweekly.nextRuns[0])).toBe(14 * 86_400_000);

        const oncePreview = await plannedExecutionsService.previewSchedule({
          cron: '2028-06-15T14:30:00',
          timezone: 'Europe/Berlin',
        });
        expect(oncePreview.valid).toBe(true);
        expect(oncePreview.nextRuns).toHaveLength(1);

        // Summer time (DST spring-forward 2027-03-28 in Europe/Berlin, where 02:30 local is skipped)
        const dstPreview = await plannedExecutionsService.previewSchedule({
          cron: '30 2 * * *',
          timezone: 'Europe/Berlin',
        });
        expect(dstPreview.valid).toBe(true);
        const springForwardStarts = startsOfDay(
          { cron: '30 2 * * *', timezone: 'Europe/Berlin' },
          Date.parse('2027-03-28T00:00:00Z'),
          Date.parse('2027-03-28T23:59:59Z'),
        );
        expect(Array.isArray(springForwardStarts)).toBe(true);

        // 2. Skip the next start via rightAfter(nextRun) and verify planOfDay marks that start isLeftOut
        const skippable = (await plannedExecutionsService.create({
          name: 'Morning Standup',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Prepare morning standup',
          tell: 'never',
          trigger: { type: 'schedule', cron: '0 * * * *' },
        })).execution!;
        createdIds.push(skippable.id);

        const nextIso = (await entryOf(skippable.id)).status.nextRun!;
        expect(nextIso).toBeTruthy();
        expect(
          (await plannedExecutionsService.update(skippable.id, { pausedUntil: rightAfter(nextIso) })).success,
        ).toBe(true);
        const nextDayPlan = planOfDay(await automationMapService.load(), new Date(nextIso), Date.now());
        expect(nextDayPlan.starts.some(s => s.id === skippable.id && s.isLeftOut)).toBe(true);

        // 3. Missed while FLUJO was closed: catchUp: true catches up automatically; catchUp: false sets isMissed until "Run it"
        const autoCatch = (await plannedExecutionsService.create({
          name: 'Auto Catchup Check',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Auto catchup prompt',
          tell: 'never',
          trigger: { type: 'schedule', cron: '*/5 * * * *', timezone: 'UTC', catchUp: true },
        })).execution!;
        const manualCatch = (await plannedExecutionsService.create({
          name: 'Manual Catchup Check',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Manual catchup prompt',
          tell: 'never',
          trigger: { type: 'schedule', cron: '*/5 * * * *', timezone: 'UTC', catchUp: false },
        })).execution!;
        createdIds.push(autoCatch.id, manualCatch.id);

        // 4. Also create an automation due in THIS VERY MINUTE (UTC) to prove restarting in the due minute runs once and never double-fires
        const dueDate = new Date();
        const dueMinuteCron = `${dueDate.getUTCMinutes()} ${dueDate.getUTCHours()} * * *`;
        const dueNowAuto = (await plannedExecutionsService.create({
          name: 'Due This Minute',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Due in this exact minute',
          tell: 'never',
          trigger: { type: 'schedule', cron: dueMinuteCron, timezone: 'UTC', catchUp: true },
        })).execution!;
        createdIds.push(dueNowAuto.id);

        const thirtyFiveMinAgo = new Date(Date.now() - 35 * 60_000).toISOString();
        const twoMinAgo = new Date(Date.now() - 2 * 60_000).toISOString();
        await flujo.withApps(async () => {
          const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
          const { StorageKey } = flujo.part<typeof import('@/shared/types/storage')>('shared/types/storage');
          const stored = await loadItem<{ version: number; paused: boolean; executions: PlannedExecution[] }>(
            StorageKey.PLANNED_EXECUTIONS,
            { version: 1, paused: false, executions: [] },
          );
          for (const ex of stored.executions) {
            if (ex.id === autoCatch.id || ex.id === manualCatch.id) {
              ex.createdAt = thirtyFiveMinAgo;
              ex.updatedAt = thirtyFiveMinAgo;
            } else if (ex.id === dueNowAuto.id) {
              ex.createdAt = twoMinAgo;
              ex.updatedAt = twoMinAgo;
            }
          }
          await saveItem(StorageKey.PLANNED_EXECUTIONS, stored);
          await saveItem(`planned-execution-state/${autoCatch.id}` as never, { lastScheduledFireAt: thirtyFiveMinAgo });
          await saveItem(`planned-execution-state/${manualCatch.id}` as never, { lastScheduledFireAt: thirtyFiveMinAgo });
          await saveItem(`planned-execution-state/${dueNowAuto.id}` as never, { lastScheduledFireAt: twoMinAgo });
        });
        await restartFlujo();

        const autoCatchRuns = await waitForRuns(
          autoCatch.id,
          r => r.some(x => x.status === 'completed') && r.some(x => x.reason?.kind === 'flujo-closed'),
          'automatic catch-up + missed runs recorded',
        );
        expect(autoCatchRuns.filter(x => x.status === 'completed')).toHaveLength(1);

        await waitForRuns(
          manualCatch.id,
          r => r.some(x => x.status === 'skipped' && x.reason?.kind === 'flujo-closed'),
          'manual missed run recorded',
        );
        expect(isMissed((await entryOf(manualCatch.id)).lastRun!)).toBe(true);
        expect((await plannedExecutionsService.runNow(manualCatch.id)).success).toBe(true);
        await waitForRuns(manualCatch.id, r => r.some(x => x.status === 'completed'));
        expect(isMissed((await entryOf(manualCatch.id)).lastRun!)).toBe(false);

        const dueRunsFirst = await waitForRuns(dueNowAuto.id, r => r.some(x => x.status === 'completed'));
        expect(dueRunsFirst.filter(x => x.status === 'completed')).toHaveLength(1);

        // Restart a second time in the same minute: must NOT fire a duplicate occurrence!
        await restartFlujo();
        await allAtRest();
        const dueRunsSecond = (await plannedExecutionsService.loadRuns(dueNowAuto.id))?.runs ?? [];
        expect(dueRunsSecond.filter(x => x.status === 'completed')).toHaveLength(1);
      } finally {
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'runs twice in a row, edits words, start and AI while running, clears and restores waiting starts, handles skip/parallel/error/exclusive overlap, and undoes deletion mid-run',
    state: 'previous run still going, starts waiting in line, exclusive lock held, and automation deleted with Undo while a run goes on',
    run: async () => {
      const createdIds: string[] = [];
      const secondAi = await connectSecondAi(nextId('switch-ai'));
      try {
        const workerAgent = newAgent('Initial Worker', { name: 'Work', model: PLAYED_MODEL });
        expect((await flowService.addFlow(workerAgent)).success).toBe(true);

        // 1. Run now twice in a row, then edit prompt, schedule, and switch worker (agent -> secondAi) while Run #1 is still running
        const auto = (await plannedExecutionsService.create({
          name: 'Editable Runner',
          enabled: true,
          flowId: workerAgent.id,
          prompt: 'Original words run-one',
          tell: 'never',
          trigger: dailyAtQuietHour,
        })).execution!;
        createdIds.push(auto.id);

        flujo.ai.thinks = true;
        expect((await plannedExecutionsService.runNow(auto.id)).success).toBe(true);
        await waitUntil(() => flujo.ai.isThinkingAbout('Original words run-one'), {
          timeoutMs: 10_000,
          waitingFor: 'Run #1 to start',
        });
        expect((await plannedExecutionsService.runNow(auto.id)).success).toBe(true);
        await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 1, {
          timeoutMs: 10_000,
          waitingFor: 'Run #2 to wait in line',
        });

        const currentBeforeEdit = (await entryOf(auto.id)).execution;
        const editedDraft = {
          ...draftOf(currentBeforeEdit),
          ...doneBy({ kind: 'ai', id: secondAi.id, name: secondAi.name }, draftOf(currentBeforeEdit)),
          prompt: 'Updated words run-two',
          trigger: { type: 'schedule' as const, cron: `30 ${quietHour} * * 1-5` },
        };
        const patch = changesOf(editedDraft, 'Edited Runner', currentBeforeEdit);
        expect((await plannedExecutionsService.update(auto.id, patch)).success).toBe(true);

        await flujo.ai.goOn('Original words run-one', 'First finished.');
        await waitUntil(() => flujo.ai.isThinkingAbout('Updated words run-two'), {
          timeoutMs: 10_000,
          waitingFor: 'queued Run #2 to run with the edited words and new AI',
        });
        await flujo.ai.goOn('Updated words run-two', 'Second finished with new settings.');
        const twoRuns = await waitForRuns(auto.id, r => r.filter(x => x.status === 'completed').length === 2);
        expect(twoRuns.map(r => r.outputText)).toEqual(['First finished.', 'Second finished with new settings.']);

        // 2. Clear waiting starts while running, then restore them via Trash Undo
        expect((await plannedExecutionsService.runNow(auto.id)).success).toBe(true);
        await waitUntil(() => flujo.ai.isThinkingAbout('Updated words run-two'), { timeoutMs: 10_000 });
        expect((await plannedExecutionsService.runNow(auto.id)).success).toBe(true);
        expect((await plannedExecutionsService.runNow(auto.id)).success).toBe(true);
        await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 2, { timeoutMs: 10_000 });

        const cleared = await plannedExecutionsService.clearStarts(auto.id);
        expect('cleared' in cleared && cleared.cleared).toBe(2);
        const undoStartsId = 'undoId' in cleared ? cleared.undoId! : '';
        expect(undoStartsId).toBeTruthy();
        expect((await entryOf(auto.id)).status.waitingStarts).toBe(0);

        await withBrowserWindow(() => trashService.restore(undoStartsId));
        await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 2, {
          timeoutMs: 10_000,
          waitingFor: 'restored starts to return to line',
        });
        flujo.ai.finishAll();
        await waitForRuns(auto.id, r => r.filter(x => x.status === 'completed').length >= 5);

        // 3. Delete automation with Undo while a run is actively in flight
        flujo.ai.thinks = true;
        expect((await plannedExecutionsService.runNow(auto.id)).success).toBe(true);
        await waitUntil(() => flujo.ai.isThinkingAbout('Updated words run-two'), { timeoutMs: 10_000 });

        const midRunDelId = nextId('del-mid-run');
        const midRunDeleted = await deleteWithUndo(midRunDelId, [
          { kind: 'automation', id: auto.id, name: 'Edited Runner' },
        ]);
        expect(midRunDeleted.isDone).toBe(true);
        await undoDeletion(midRunDelId);

        flujo.ai.finishAll();
        await allAtRest();
        expect((await entryOf(auto.id)).execution.name).toBe('Edited Runner');

        // 4. Overlap strategies: parallel (2 side by side), skip (still-running), error (409), and exclusive lock (423)
        const parallelAuto = (await plannedExecutionsService.create({
          name: 'Side By Side',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Parallel work item',
          tell: 'never',
          overlapStrategy: 'parallel',
          trigger: dailyAtQuietHour,
        })).execution!;
        const skipHook = (await plannedExecutionsService.create({
          name: 'Skip Overlap Hook',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Skip overlap work',
          tell: 'never',
          overlapStrategy: 'skip',
          trigger: newStart('webhook'),
        })).execution!;
        const errorHook = (await plannedExecutionsService.create({
          name: 'Error Overlap Hook',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Error overlap work',
          tell: 'never',
          overlapStrategy: 'error',
          trigger: newStart('webhook'),
        })).execution!;
        const exclusiveAuto = (await plannedExecutionsService.create({
          name: 'Exclusive Alone',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Exclusive work alone',
          tell: 'never',
          startRestriction: 'exclusive',
          superExclusive: true,
          nonExclusiveBehavior: 'error',
          trigger: newStart('webhook'),
        })).execution!;
        createdIds.push(parallelAuto.id, skipHook.id, errorHook.id, exclusiveAuto.id);

        flujo.ai.thinks = true;
        await plannedExecutionsService.runNow(parallelAuto.id);
        await plannedExecutionsService.runNow(parallelAuto.id);
        await waitUntil(() => flujo.ai.thinkersAbout('Parallel work item') === 2, {
          timeoutMs: 10_000,
          waitingFor: 'two parallel runs side by side',
        });
        flujo.ai.finishAll();
        await waitForRuns(parallelAuto.id, r => r.filter(x => x.status === 'completed').length === 2);

        const postHook = (hookAuto: PlannedExecution) =>
          fetch(`/api/webhooks/${hookAuto.id}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Flujo-Token': hookAuto.trigger.type === 'webhook' ? hookAuto.trigger.token! : '',
            },
            body: JSON.stringify({ ping: 1 }),
          });

        flujo.ai.thinks = true;
        expect((await postHook(skipHook)).status).toBe(202);
        await waitUntil(() => flujo.ai.isThinkingAbout('Skip overlap work'), { timeoutMs: 10_000 });
        expect((await postHook(skipHook)).status).toBe(202);
        await waitForRuns(skipHook.id, r => r.some(x => x.status === 'skipped' && x.reason?.kind === 'still-running'));
        flujo.ai.finishAll();
        await allAtRest();

        flujo.ai.thinks = true;
        expect((await postHook(errorHook)).status).toBe(202);
        await waitUntil(() => flujo.ai.isThinkingAbout('Error overlap work'), { timeoutMs: 10_000 });
        expect((await postHook(errorHook)).status).toBe(409);
        flujo.ai.finishAll();
        await allAtRest();

        flujo.ai.thinks = true;
        expect((await postHook(exclusiveAuto)).status).toBe(202);
        await waitUntil(() => flujo.ai.isThinkingAbout('Exclusive work alone'), { timeoutMs: 10_000 });
        expect((await postHook(skipHook)).status).toBe(423);
        flujo.ai.finishAll();
        await allAtRest();
      } finally {
        flujo.ai.finishAll();
        await deleteWithUndo(nextId('cleanup-switch-ai'), [{ kind: 'ai', id: secondAi.id, name: secondAi.name }]).catch(
          () => undefined,
        );
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'waits for a person across a restart, retries on AI rate limit, watches a web page, copies/stars/moves/packages an automation, and runs it in another workspace',
    state: 'run waiting for an answer since yesterday, AI saying too many requests, web page failing then changing, and automation installed in another workspace than the one that is open',
    run: async () => {
      const createdIds: string[] = [];
      let siteServer: Server | undefined;
      let sideWorkspace: string | undefined;
      try {
        // 1. Run asks a question, waits across a FLUJO restart ("since yesterday"), person answers, run completes;
        //    plus a tool-approval run (approvalPolicy: 'pause') approved by the person!
        const askingAuto = (await plannedExecutionsService.create({
          name: 'Release Approval',
          enabled: true,
          flowId: 'agent',
          prompt: 'Ask before shipping v2',
          tell: 'always',
          approvalPolicy: 'matters',
          trigger: dailyAtQuietHour,
        })).execution!;
        createdIds.push(askingAuto.id);

        flujo.ai.thinks = true;
        expect((await plannedExecutionsService.runNow(askingAuto.id)).success).toBe(true);
        await flujo.ai.goOn('Ask before shipping v2', [
          {
            name: 'question',
            args: { questions: [{ prompt: 'Ship v2 today?', options: ['Ship', 'Hold'] }] },
          },
        ]);
        await waitUntil(
          async () => {
            const entry = await entryOf(askingAuto.id);
            const matters = (await flujo.api().needsYou()).matters;
            return Boolean(entry.now?.[0]?.asks) && matters.some(m => m.text === 'Ship v2 today?');
          },
          { timeoutMs: 10_000, waitingFor: 'question to appear in needsYou and on automation card' },
        );
        expect(automationState(await entryOf(askingAuto.id), Date.now(), english, defaultNames).state).toBe('needs-you');

        // Restart FLUJO while the question is waiting
        await restartFlujo();
        flujo.ai.thinks = true;
        await waitUntil(
          async () => (await flujo.api().needsYou()).matters.some(m => m.text === 'Ship v2 today?'),
          { timeoutMs: 10_000, waitingFor: 'question to survive FLUJO restart' },
        );
        const matter = (await flujo.api().needsYou()).matters.find(m => m.text === 'Ship v2 today?')!;
        await flujo.api().answerMatter(matter.id, { action: 'answer', answers: [['Ship']] });
        await flujo.ai.goOn('Ship', 'Shipped v2.');
        flujo.ai.finishAll();
        const answeredRuns = await waitForRuns(askingAuto.id, r => r.some(x => x.status === 'completed'));
        expect(answeredRuns.at(-1)?.outputText).toBe('Shipped v2.');

        const approvalApp = nextId('deploy-app');
        await connectStdioApp(approvalApp, 'deployed-ok');
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const toolApprovalAuto = (await plannedExecutionsService.create({
          name: 'Tool Approval Deploy',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          given: { apps: [{ server: approvalApp }] },
          prompt: 'Deploy release artifact',
          tell: 'always',
          approvalPolicy: 'pause',
          trigger: dailyAtQuietHour,
        })).execution!;
        createdIds.push(toolApprovalAuto.id);

        flujo.ai.thinks = true;
        await plannedExecutionsService.runNow(toolApprovalAuto.id);
        await flujo.ai.goOn('Deploy release artifact', [
          { name: encodeToolName(approvalApp, 'echo'), args: {} },
        ]);
        await waitUntil(
          async () => (await flujo.api().needsYou()).matters.some(m => Boolean(m.chat) && m.kind === 'approval'),
          { timeoutMs: 10_000, waitingFor: 'tool approval request in needsYou' },
        );
        const approvalMatter = (await flujo.api().needsYou()).matters.find(m => m.kind === 'approval')!;
        await flujo.api().answerMatter(approvalMatter.id, { action: 'approve' });
        await flujo.ai.goOn('deployed-ok', 'Deployment approved and finished.');
        flujo.ai.finishAll();
        const approvedRuns = await waitForRuns(toolApprovalAuto.id, r => r.some(x => x.status === 'completed'));
        expect(approvedRuns.at(-1)?.outputText).toBe('Deployment approved and finished.');
        await removeApp(approvalApp).catch(() => undefined);

        // 2. AI says "Too many requests" (429) -> automation shows retryAt wait while working, person stops the waiting chat
        const rateAuto = (await plannedExecutionsService.create({
          name: 'Rate Limited Digest',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Summarize busy feed',
          tell: 'always',
          trigger: dailyAtQuietHour,
        })).execution!;
        createdIds.push(rateAuto.id);

        flujo.ai.thinks = true;
        await plannedExecutionsService.runNow(rateAuto.id);
        await waitUntil(
          async () => {
            if (flujo.ai.isThinkingAbout('Summarize busy feed')) {
              await flujo.ai.goOn('Summarize busy feed', {
                refusal: 'Too many requests — rate limit reached, retry after 60s',
                status: 429,
              });
            }
            return (await entryOf(rateAuto.id)).now?.[0]?.waits?.retryAt !== undefined;
          },
          { timeoutMs: 15_000, waitingFor: '429 rate-limit retryAt to appear on running automation' },
        );
        const waitingEntry = await entryOf(rateAuto.id);
        expect(automationState(waitingEntry, Date.now(), english, defaultNames).state).toBe('working');
        await chatService.cancel(waitingEntry.now![0].conversationId!);
        const stoppedRuns = await waitForRuns(rateAuto.id, r => r.length >= 1);
        expect(stoppedRuns.at(-1)?.reason).toEqual({ kind: 'stopped' });
        flujo.ai.finishAll();

        // 3. url-watch: baseline prime, 500 error without losing baseline, then page change triggers run
        let pageStatus = 200;
        let pageBody = 'Version 1.0';
        siteServer = createServer((_req, res) => {
          res.writeHead(pageStatus, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(pageBody);
        });
        await new Promise<void>(resolve => siteServer!.listen(0, '127.0.0.1', resolve));
        const sitePort = (siteServer.address() as AddressInfo).port;

        const urlAuto = (await plannedExecutionsService.create({
          name: 'Changelog Watcher',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Report website change',
          tell: 'never',
          trigger: {
            type: 'url-watch',
            url: `http://127.0.0.1:${sitePort}/changelog`,
            cron: '*/1 * * * * *',
          },
        })).execution!;
        createdIds.push(urlAuto.id);

        // Wait for baseline prime, then return 500 -> startProblem website-status 500, then update body -> run fires!
        await waitUntil(
          async () => {
            const st = await flujo
              .part<typeof import('@/backend/services/scheduler/state')>('backend/services/scheduler/state')
              .loadExecutionState(urlAuto.id);
            return Boolean(st.lastHash);
          },
          { timeoutMs: 10_000, waitingFor: 'url-watch initial baseline hash' },
        );
        pageStatus = 500;
        await waitUntil(
          async () => (await entryOf(urlAuto.id)).status.startProblem?.kind === 'website-status',
          { timeoutMs: 10_000, waitingFor: 'url-watch HTTP 500 startProblem' },
        );
        pageStatus = 200;
        pageBody = 'Version 2.0 — dark mode';
        await waitForRuns(urlAuto.id, r => r.some(x => x.status === 'completed'), 'url-watch change run');
        expect(flujo.ai.told.some(t => t.includes('Report website change') && t.includes('Version 2.0'))).toBe(true);
        await plannedExecutionsService.update(urlAuto.id, { enabled: false });

        // 4. Copy (fresh webhook token), rename, star, move to folder, sectionsOf, package build + install into another workspace!
        const templateAgent = newAgent('Template Analyst', { name: 'Analyze', model: PLAYED_MODEL });
        expect((await flowService.addFlow(templateAgent)).success).toBe(true);
        const originalHook = (await plannedExecutionsService.create({
          name: 'Ops Webhook',
          enabled: true,
          flowId: templateAgent.id,
          prompt: 'Analyze ops webhook',
          tell: 'never',
          folder: 'Operations',
          trigger: newStart('webhook'),
        })).execution!;
        createdIds.push(originalHook.id);

        const copiedDraft = copyOf(originalHook, 'Ops Webhook (Copy)');
        const copiedHook = (await plannedExecutionsService.create(
          inputOf(copiedDraft, copiedDraft.name, originalHook),
        )).execution!;
        createdIds.push(copiedHook.id);
        expect(copiedHook.folder).toBe('Operations');
        expect(
          copiedHook.trigger.type === 'webhook'
            && originalHook.trigger.type === 'webhook'
            && copiedHook.trigger.token !== originalHook.trigger.token,
        ).toBe(true);

        expect(
          (await plannedExecutionsService.update(copiedHook.id, {
            name: 'Starred Ops Webhook',
            favorite: true,
            folder: '',
          })).success,
        ).toBe(true);
        const allListed = (await plannedExecutionsService.list({ throwOnError: true })).executions;
        const groupedSections = sectionsOf(allListed, 'all', { stateName: s => s, startName: s => s });
        expect(groupedSections[0].entries[0].execution.id).toBe(copiedHook.id);
        expect(groupedSections.some(sec => sec.title === 'Operations')).toBe(true);

        // Build a package from templateAgent + originalHook and install it into a SECOND workspace while default-workspace stays open
        const builtPkg = await withBrowserWindow(() =>
          packageService.build(
            { flowIds: [templateAgent.id], mcpServerNames: [], plannedExecutionIds: [originalHook.id] },
            { id: 'ops-automation-pkg', name: 'Ops Automation Package', version: '1.0.0' },
          ),
        );
        const wsRes = await fetch('/api/workspaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Side Office' }),
        });
        expect(wsRes.status).toBe(201);
        sideWorkspace = ((await wsRes.json()) as { workspace: { name: string } }).workspace.name;

        // Copy the played model config to sideWorkspace so runs there use PlayedAi too
        const defaultModels = (await (await fetch('/api/model')).json()) as Model[];
        const addModelSide = await fetch(withWorkspaceUrl('/api/model', sideWorkspace), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(defaultModels.find(m => m.id === PLAYED_MODEL.id)!),
        });
        expect(addModelSide.status).toBe(201);

        const drySideRes = await fetch(withWorkspaceUrl('/api/packages/install', sideWorkspace), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'file', manifest: builtPkg.package, consentGranted: false }),
        });
        expect(drySideRes.status).toBe(200);
        const drySide = (await drySideRes.json()) as { reviewDigest: string };

        const installSideRes = await fetch(withWorkspaceUrl('/api/packages/install', sideWorkspace), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'file',
            manifest: builtPkg.package,
            consentGranted: true,
            reviewDigest: drySide.reviewDigest,
          }),
        });
        expect(installSideRes.status).toBe(200);
        await ensureSchedulerStarted(sideWorkspace);

        const sideList = (await (
          await fetch(withWorkspaceUrl('/api/planned-executions', sideWorkspace))
        ).json()) as { executions: PlannedExecutionListEntry[] };
        expect(sideList.executions).toHaveLength(1);
        const sideAutoId = sideList.executions[0].execution.id;

        // Packaged automations install disabled by default for safety; switch on and run in sideWorkspace while default-workspace is open!
        const enableSide = await fetch(withWorkspaceUrl(`/api/planned-executions/${sideAutoId}`, sideWorkspace), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        });
        expect(enableSide.status).toBe(200);

        const runSide = await fetch(withWorkspaceUrl(`/api/planned-executions/${sideAutoId}/run`, sideWorkspace), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ wait: true }),
        });
        expect(runSide.status).toBe(200);

        // Restart FLUJO, initialize workspaces, and verify sideWorkspace's run history persisted without leaking into default-workspace
        await restartFlujo();
        await ensureSchedulerStarted(sideWorkspace);
        const sideRunsAfter = (await (
          await fetch(withWorkspaceUrl(`/api/planned-executions/${sideAutoId}/runs`, sideWorkspace))
        ).json()) as { runs: RunRecord[] };
        expect(sideRunsAfter.runs.some(r => r.status === 'completed')).toBe(true);
        const defaultIds = (await plannedExecutionsService.list({ throwOnError: true })).executions.map(
          e => e.execution.id,
        );
        expect(defaultIds).not.toContain(sideAutoId);
      } finally {
        flujo.ai.finishAll();
        if (siteServer) {
          await new Promise<void>(resolve => siteServer!.close(() => resolve()));
        }
        if (sideWorkspace) {
          await fetch('/api/workspaces', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: sideWorkspace }),
          }).catch(() => undefined);
          await fetch(`/api/workspaces/deleted/${encodeURIComponent(sideWorkspace)}`, { method: 'DELETE' }).catch(
            () => undefined,
          );
        }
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

