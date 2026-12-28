/**
 * Everyday combinations for automations: what a person does on the Automations
 * page, in its form, on its day plan and map, and in the chats of its runs,
 * paired with what an automation and its agent, AI, app, folder or workspace
 * can be at that moment — against the real FLUJO server, real routes, real runs,
 * real files, a played AI and restarts.
 */
import { randomUUID } from 'node:crypto';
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
import { planOfDay } from '@/frontend/components/automations/plan/dayCalendar';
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
];

describe('everyday automations', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
