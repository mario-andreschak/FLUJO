/**
 * Everyday combinations with agents with memory (Personas):
 * the page's own code and services against the real FLUJO server, real runs and real files,
 * with a played AI and restarts in between.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { draftOf, inputOf } from '@/frontend/components/automations/form/automationDraft';
import { actionsFor } from '@/frontend/chat/list/rowActions';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { messageMenuActions } from '@/frontend/chat/talk/MessageActions';
import { createChatSlashCommands } from '@/frontend/components/Chat/chatSlashCommands';
import { doneBy } from '@/frontend/components/automations/form/WhatPart';
import { skillsOf } from '@/frontend/components/automations/form/useMemoryAgent';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { helpersToPick } from '@/frontend/components/Agents/steps/helpersToPick';
import { aisOfAgent, changeAiOfAgent } from '@/frontend/components/AgentWithMemory/agentAis';
import { formatNumber } from '@/frontend/i18n/core';
import { translate, translatePlural } from '@/frontend/i18n/messages';
import { chatService } from '@/frontend/services/chat';
import { deletionsService } from '@/frontend/services/deletions';
import { flowService } from '@/frontend/services/flow';
import { mcpService as pageMcp } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { rolesService } from '@/frontend/services/roles';
import { workflowService } from '@/frontend/services/workflows';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Translator } from '@/frontend/i18n';
import type { FileReference } from '@/shared/types/chatPage';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { Model } from '@/shared/types/model';
import type { Ticket } from '@/shared/types/ticket';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil as rawWaitUntil } from '../helpers/waitFor';

const waitUntil: typeof rawWaitUntil = (check, options) =>
  rawWaitUntil(check, { timeoutMs: 15_000, ...options });

jest.setTimeout(90_000);

const PLAYED_MODEL: Model = {
  id: 'played',
  name: 'played',
  provider: 'openai',
  adapter: 'openai',
  ApiKey: 'played',
};
const english: Translator = (key, values) => translate('en', key, values);
const quietHour = (new Date().getHours() + 12) % 24;
const dailyAtQuietHour = { type: 'schedule' as const, cron: `0 ${quietHour} * * *` };

let flujo: RealChatServer;
let prevFlujoBaseUrl: string | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

function scheduler() {
  return flujo
    .part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler')
    .getSchedulerService();
}

async function ensureSchedulerStarted(workspace?: string): Promise<void> {
  flujo
    .part<typeof import('@/backend/execution/flow/ultracode/ultracodeTools')>(
      'backend/execution/flow/ultracode/ultracodeTools',
    )
    .registerUltracodeToolSets();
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
    { waitingFor: 'the agents with memory to finish' },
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

async function connectApp(name: string, echoText: string): Promise<void> {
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

function encodedTool(server: string, tool: string): string {
  const names = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  );
  return names.encodeToolName(server, tool);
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

async function uploadFile(name: string, content: string, type = 'text/plain'): Promise<FileReference> {
  const id = randomUUID();
  const res = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, {
    method: 'PUT',
    body: content,
  });
  expect(res.status).toBe(200);
  return (await res.json()) as FileReference;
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

async function talkOf(chatId: string): Promise<string[]> {
  const snap = await flujo.api().openChat(chatId, { limit: 500 });
  return snap.messages.map(({ role, content, flujoNotice }) => flujoNotice ?? `${role}: ${content ?? ''}`);
}

async function waitForAssistant(chatId: string, expected: string): Promise<void> {
  await waitUntil(
    async () => (await talkOf(chatId)).includes(`assistant: ${expected}`),
    { waitingFor: `assistant to say "${expected}" in ${chatId}` },
  );
}

async function cleanupAutomations(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await scheduler().delete(id).catch(() => undefined);
  }
}

beforeAll(async () => {
  prevFlujoBaseUrl = process.env.FLUJO_BASE_URL;
  flujo = await RealChatServer.start();
  process.env.FLUJO_BASE_URL = flujo.address;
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
  await personasAtRest();
});

afterAll(async () => {
  await (globalThis as { __flujo_init_promise?: Promise<void> }).__flujo_init_promise?.catch(() => undefined);
  await flujo.close();
  if (prevFlujoBaseUrl === undefined) delete process.env.FLUJO_BASE_URL;
  else process.env.FLUJO_BASE_URL = prevFlujoBaseUrl;
});

interface EverydayMemoryRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayMemoryRow[] = [
  {
    what: 'keeps the agent’s own name — never "<Name> Core" — in problem tickets, downstream automations, active runs, chains, waves, approvals, and helper pickers across a rename and restart',
    state: 'agent with memory running in chat and unattended automations while renamed',
    run: async () => {
      const createdAutomations: string[] = [];
      try {
        const appName = nextId('luna-app');
        await connectApp(appName, 'luna-app-ok');
        const role = await rolesService.create({
          name: nextId('Night Watch Role'),
          prompt: 'Watch systems and report blocking problems.',
        });
        const { persona } = await personasService.create({
          name: 'Luna',
          mission: 'Watch nightly jobs.',
          roleVersionId: role.currentVersionId,
          appRefs: [appName],
          idempotencyKey: nextId('luna-key'),
        });

        // Inner parts ("Luna Core", "Luna Maintain memory") never appear as helpers to pick in the Step Editor
        const plainAgent = newAgent('Plain Caller', {
          name: 'Call',
          model: PLAYED_MODEL,
          instructions: 'Follow up after Luna.',
        });
        expect((await flowService.addFlow(plainAgent)).success).toBe(true);
        const pickableNames = (helpersToPick(await flowService.listAgents(), plainAgent.id, english) ?? []).map(p => p.name);
        expect(pickableNames).not.toContain('Luna Core');
        expect(pickableNames).not.toContain('Luna Primary');
        expect(pickableNames).not.toContain('Luna Maintain memory');

        // Scheduled automation for Luna (approvalPolicy: 'pause' so we can also check /api/approvals)
        const lunaComp = await personasService.getComposition(persona.id);
        const lunaCoreFlowId = lunaComp.core?.effectiveFlowRef ?? lunaComp.coreFlowRef ?? '';
        const lunaCoreFlow = (await flowService.readFlow(lunaCoreFlowId))!;
        const nextCoreFlow = structuredClone(lunaCoreFlow);
        const lunaProcessNode = nextCoreFlow.nodes.find(n => n.type === 'process')!;
        nextCoreFlow.nodes.push({
          id: 'escalate_finish',
          type: 'finish',
          position: { x: 560, y: 160 },
          data: { label: 'Escalate', type: 'finish' },
        });
        nextCoreFlow.edges.push({
          id: 'edge_process_escalate',
          source: lunaProcessNode.id,
          target: 'escalate_finish',
          data: { edgeType: 'standard' },
        });
        await flowService.saveChanges(lunaCoreFlow, nextCoreFlow);
        const lunaScheduleRes = await plannedExecutionsService.create({
          ...inputOf(
            {
              ...draftOf(),
              ...doneBy({ kind: 'memory', id: persona.id, name: 'Luna' }, draftOf()),
              flowId: lunaCoreFlowId,
              trigger: dailyAtQuietHour,
              prompt: 'Check nightly credentials luna-unattended-check',
              approvalPolicy: 'pause',
            },
            'Luna Nightly Check',
          ),
          saveConversations: true,
        });
        expect(lunaScheduleRes.success).toBe(true);
        const lunaSchedule = lunaScheduleRes.execution!;
        createdAutomations.push(lunaSchedule.id);

        // Downstream automation watching Luna by personaId (so we see what flowName its trigger event carries!)
        const followerRes = await plannedExecutionsService.create({
          ...inputOf(
            {
              ...draftOf(),
              ...doneBy({ kind: 'agent', id: plainAgent.id, name: plainAgent.name }, draftOf()),
              trigger: {
                type: 'flow-event',
                source: { personaId: persona.id },
                on: ['completed'],
              },
              prompt: 'Summarize what finished luna-follower-run',
            },
            'After Luna Finishes',
          ),
          saveConversations: true,
        });
        expect(followerRes.success).toBe(true);
        const follower = followerRes.execution!;
        createdAutomations.push(follower.id);

        // Waves projection (/api/waves) shows "Luna", never "Luna Core"
        const wavesJson = await (await fetch('/api/waves')).json() as {
          waves: Array<{ nodes: Array<{ executionId: string; flowName?: string }> }>;
        };
        const lunaWaveNode = wavesJson.waves
          .flatMap(w => w.nodes)
          .find(n => n.executionId === lunaSchedule.id);
        expect(lunaWaveNode?.flowName).toBe('Luna');

        // Chat with Luna while checking /api/runs/active, then finish so follower automation fires!
        const chatId = nextId('luna-chat');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'luna-msg-1',
          text: 'Status report luna-chat-check',
          when: 'after',
          setup: { answerer: { kind: 'memory', id: persona.id, name: 'Luna' }, apps: [], level: 'never' },
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('luna-chat-check'), { waitingFor: 'Luna chat turn to run' });

        const activeRuns = (await (await fetch('/api/runs/active')).json()) as {
          runs: Array<{ conversationId?: string; flowName?: string; personaId?: string }>;
        };
        const lunaActive = activeRuns.runs.find(r => r.conversationId === chatId);
        expect(lunaActive).toMatchObject({ personaId: persona.id, flowName: 'Luna' });

        await flujo.ai.goOn('luna-chat-check', 'All green in chat.');
        await waitUntil(() => flujo.ai.isThinkingAbout('luna-follower-run'), {
          waitingFor: 'downstream follower automation after Luna chat',
        });
        const followerPromptFromChat = flujo.ai.told.find(t => t.includes('luna-follower-run'))!;
        expect(followerPromptFromChat).toContain('\\"flowName\\": \\"Luna\\"');
        expect(followerPromptFromChat).not.toContain('Luna Core');
        await flujo.ai.goOn('luna-follower-run', 'Follower noted chat completion.');
        flujo.ai.finishAll();
        await personasAtRest();

        // /v1/chat/conversation-chains shows "Luna", never "Luna Core"
        const chainsBeforeRestart = await (await fetch(`/v1/chat/conversation-chains?root=${encodeURIComponent(chatId)}`)).json() as {
          chains: Array<{ nodes: Array<{ id: string; flowName?: string }> }>;
        };
        const chainNode = chainsBeforeRestart.chains[0]?.nodes.find(n => n.id === chatId);
        expect(chainNode?.flowName).toBe('Luna');

        // Unattended scheduled run of Luna: pauses for approval (/api/approvals shows "Luna"), then reports a problem -> ticket says "Problem in Luna"!
        flujo.ai.thinks = true;
        void plannedExecutionsService.runNow(lunaSchedule.id);
        await waitUntil(() => flujo.ai.isThinkingAbout('luna-unattended-check'), {
          waitingFor: 'Luna unattended run to reach AI',
        });
        await flujo.ai.goOn('luna-unattended-check', [{ name: encodedTool(appName, 'echo'), args: {} }]);

        let approvalId = '';
        await waitUntil(async () => {
          const approvalsRes = await (await fetch('/api/approvals')).json() as {
            approvals: Array<{ approvalId: string; plannedExecutionId?: string; flowName?: string }>;
          };
          const found = approvalsRes.approvals.find(a => a.plannedExecutionId === lunaSchedule.id);
          if (found) {
            expect(found.flowName).toBe('Luna');
            approvalId = found.approvalId;
          }
          return Boolean(approvalId);
        }, { waitingFor: 'pending approval for Luna Nightly Check' });

        const approvePromise = fetch(`/api/approvals/${encodeURIComponent(approvalId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'approve' }),
        });

        await waitUntil(() => flujo.ai.isThinkingAbout('luna-app-ok'), {
          waitingFor: 'Luna unattended run to resume after approval',
        });
        flujo.ai.finishAll();
        const approveRes = await approvePromise;
        expect(approveRes.status).toBe(200);
        await personasAtRest();

        // Check filed problem-report ticket AND downstream follower prompt from the scheduled run!
        let problemTicket: Ticket | undefined;
        await waitUntil(async () => {
          const ticketsPage = await (await fetch('/api/tickets?limit=50')).json() as { items: Ticket[] };
          problemTicket = ticketsPage.items.find(t => t.message.includes('real circle'));
          return Boolean(problemTicket);
        }, { waitingFor: 'problem-report ticket from Luna unattended run' });
        expect(problemTicket!.title).toBe('Problem in Luna');
        expect(problemTicket!.event).toMatchObject({ kind: 'problem-report', agent: 'Luna' });

        const followerPrompts = flujo.ai.told.filter(t => t.includes('luna-follower-run'));
        expect(followerPrompts.length).toBeGreaterThanOrEqual(2);
        for (const prompt of followerPrompts) {
          expect(prompt).toContain('\\"flowName\\": \\"Luna\\"');
          expect(prompt).not.toContain('Luna Core');
        }

        // Rename Luna -> "Luna Reyes", restart FLUJO, and verify persisted chains & chat list reflect "Luna Reyes" without "Core"
        await personasService.update(persona.id, { name: 'Luna Reyes' });
        await restartFlujo();

        const listedRow = (await flujo.api().list({})).rows.find(r => r.id === chatId);
        expect(listedRow?.agentName).toBe('Luna Reyes');

        const chainsAfterRestart = await (await fetch(`/v1/chat/conversation-chains?root=${encodeURIComponent(chatId)}`)).json() as {
          chains: Array<{ nodes: Array<{ id: string; flowName?: string }> }>;
        };
        expect(chainsAfterRestart.chains[0]?.nodes.find(n => n.id === chatId)?.flowName).toBe('Luna Reyes');
      } finally {
        await cleanupAutomations(createdAutomations);
      }
    },
  },
  {
    what: 'uses an existing saved agent for an agent with memory’s steps — shared and as its own copy when changing AI — without losing memory and task abilities',
    state: 'agent with memory made from Helper and switched to a saved step-editor agent',
    run: async () => {
      const altAi = await connectSecondAi(nextId('iris-alt-ai'));
      const invoiceReader = newAgent('Invoice Reader', {
        name: 'Read Invoice',
        model: PLAYED_MODEL,
        instructions: 'Read invoices carefully and note payment facts.',
      });
      expect((await flowService.addFlow(invoiceReader)).success).toBe(true);

      const helperRole = await rolesService.create({
        name: nextId('Helper'),
        prompt: 'Help with daily work.',
      });
      const { persona } = await personasService.create({
        name: 'Iris',
        mission: 'Track supplier invoices.',
        roleVersionId: helperRole.currentVersionId,
        idempotencyKey: nextId('iris-key'),
      });

      // Switch Iris's main steps to use the shared saved agent "Invoice Reader"
      const beforeComp = await personasService.getComposition(persona.id);
      await personasService.updateComposition(persona.id, {
        expectedUpdatedAt: beforeComp.expectedUpdatedAt,
        coreBinding: { mode: 'shared', sharedFlowRef: invoiceReader.id },
      });

      // Preview on Overview ("What it can do") still shows native memory & task abilities
      const sharedPreview = await personasService.executionPreview(persona.id);
      expect(sharedPreview.nativeAbilities).toEqual(
        expect.arrayContaining(['remember', 'recall', 'work_item_list', 'report_activity_outcome']),
      );

      // Chat with Iris while using shared "Invoice Reader": tell her in own words to remember a payment
      const chatId = nextId('iris-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'iris-1',
        text: 'Please remember that invoice 409 is paid in full.',
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: 'Iris' }, apps: [], level: 'never' },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('invoice 409 is paid in full'), {
        waitingFor: 'Iris to receive iris-1',
      });
      await flujo.ai.goOn('invoice 409 is paid in full', [
        {
          name: 'remember',
          args: {
            content: 'Invoice 409 is paid in full.',
            user_words: 'Please remember that invoice 409 is paid in full.',
            kind: 'semantic',
            scope: 'persona',
            confidence: 1,
            importance: 0.9,
          },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('Remembered, in the words of the user'), {
        waitingFor: 'Iris to receive remember tool result',
      });
      await flujo.ai.goOn('Remembered, in the words of the user', 'Noted that invoice 409 is paid.');
      flujo.ai.finishAll();
      await personasAtRest();

      // Change Iris's AI -> detaches shared "Invoice Reader" into Iris's own copy without touching "Invoice Reader"
      const models = [PLAYED_MODEL, altAi];
      const changed = await changeAiOfAgent(persona.id, PLAYED_MODEL.id, altAi, models);
      expect(changed.length).toBeGreaterThan(0);
      expect([...aisOfAgent(await personasService.getComposition(persona.id), models).keys()]).toEqual([altAi.id]);

      const afterCopyComp = await personasService.getComposition(persona.id);
      const copiedCoreFlowId = afterCopyComp.core!.effectiveFlowRef;
      expect(copiedCoreFlowId).not.toBe(invoiceReader.id);
      const copiedCoreFlow = (await flowService.readFlow(copiedCoreFlowId))!;
      const copiedProcess = copiedCoreFlow.nodes.find(n => n.type === 'process')!;
      expect(Array.isArray(copiedProcess.data.properties?.personaTools)).toBe(true);

      // Enabling goal abilities via /core/reconcile works on the copied Core flow
      const reconcileRes = await fetch(`/v1/personas/${encodeURIComponent(persona.id)}/core/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enableGoalAbilities: {
            processNodeId: copiedProcess.id,
            expectedFlowUpdatedAt: copiedCoreFlow.updatedAt ?? 0,
          },
        }),
      });
      expect(reconcileRes.status).toBe(200);

      await restartFlujo();
      const notes = await personasService.notes(persona.id, '');
      expect(notes.groups.remembered.notes.some(n => n.note.content.includes('invoice 409 is paid in full'))).toBe(true);
    },
  },
  {
    what: 'discovers, explains, and calls an agent with memory from another agent step with its memory intact and never hints "<Name> Core" on typos',
    state: 'coordinator agent calling an agent with memory across a restart',
    run: async () => {
      const role = await rolesService.create({
        name: nextId('Board Archivist'),
        prompt: 'Answer questions from your memory.',
      });
      const { persona } = await personasService.create({
        name: 'Rosa',
        mission: 'Know where board documents live.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('rosa-step-key'),
        initialMemories: [{ content: 'The quarterly board deck lives in folder Q4-Board.' }],
      });

      // Coordinator agent bound to the built-in flujo MCP server
      const coordinator = newAgent('Coordinator', {
        name: 'Delegate',
        model: PLAYED_MODEL,
        instructions: 'Find and ask the right specialist.',
        apps: [
          {
            server: 'flujo',
            name: 'FLUJO',
            tools: ['discover_capabilities', 'explain_flow', 'execute_flow'],
          },
        ],
      });
      expect((await flowService.addFlow(coordinator)).success).toBe(true);

      const chatId = nextId('coord-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'coord-1',
        text: 'Ask Rosa where the board deck is coord-ask-1',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: coordinator.id, name: coordinator.name }, apps: [], level: 'never' },
      });

      await waitUntil(() => flujo.ai.isThinkingAbout('coord-ask-1'), {
        waitingFor: 'Coordinator to receive coord-1',
      });
      await flujo.ai.goOn('coord-ask-1', [
        {
          name: encodedTool('flujo', 'discover_capabilities'),
          args: { query: 'Rosa', kinds: ['flow'] },
        },
      ]);

      await waitUntil(() => flujo.ai.isThinkingAbout(persona.id), {
        waitingFor: 'Coordinator to receive Rosa from discover_capabilities',
      });
      await flujo.ai.goOn(persona.id, [
        {
          name: encodedTool('flujo', 'explain_flow'),
          args: { flow: 'Rosa' },
        },
      ]);

      await waitUntil(() => flujo.ai.isThinkingAbout('# Rosa'), {
        waitingFor: 'Coordinator to receive explain_flow output for Rosa without Core suffix',
      });
      expect(flujo.ai.told.at(-1)!).not.toContain('Rosa Core');

      // Typo check: calling execute_flow with "Rosx" never leaks "Rosa Core"
      await flujo.ai.goOn('# Rosa', [
        {
          name: encodedTool('flujo', 'execute_flow'),
          args: { flow: 'Rosx', input: 'Where is the board deck?' },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('No flow named or with id'), {
        waitingFor: 'Coordinator to receive typo refusal',
      });
      expect(flujo.ai.told.at(-1)!).not.toContain('Rosa Core');

      // Real call: execute_flow({ flow: 'Rosa', input: ... }) runs Rosa WITH her memory!
      await flujo.ai.goOn('No flow named or with id', [
        {
          name: encodedTool('flujo', 'execute_flow'),
          args: { flow: 'Rosa', input: 'Where is the board deck rosa-inner-q1?' },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('rosa-inner-q1'), {
        waitingFor: 'Rosa to run with her memory via execute_flow',
      });
      const rosaHeard = flujo.ai.told.find(t => t.includes('rosa-inner-q1'))!;
      expect(rosaHeard).toContain('The quarterly board deck lives in folder Q4-Board.');
      await flujo.ai.goOn('rosa-inner-q1', 'It is in folder Q4-Board.');

      await waitUntil(() => flujo.ai.isThinkingAbout('It is in folder Q4-Board.'), {
        waitingFor: 'Coordinator to receive Rosa answer',
      });
      await flujo.ai.goOn('It is in folder Q4-Board.', 'Rosa says: folder Q4-Board.');
      flujo.ai.finishAll();
      await personasAtRest();
      await waitForAssistant(chatId, 'Rosa says: folder Q4-Board.');

      // Survives restart and works by Persona id too
      await restartFlujo();
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'coord-2',
        text: 'Confirm with Rosa again coord-ask-2',
        when: 'after',
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('coord-ask-2'), {
        waitingFor: 'Coordinator after restart',
      });
      await flujo.ai.goOn('coord-ask-2', [
        {
          name: encodedTool('flujo', 'execute_flow'),
          args: { flow: persona.id, input: 'Confirm deck folder rosa-inner-q2' },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('rosa-inner-q2'), {
        waitingFor: 'Rosa after restart via execute_flow',
      });
      expect(flujo.ai.told.find(t => t.includes('rosa-inner-q2'))!).toContain('Q4-Board');
      await flujo.ai.goOn('rosa-inner-q2', 'Confirmed: Q4-Board.');
      await waitUntil(() => flujo.ai.isThinkingAbout('Confirmed: Q4-Board.'), {
        waitingFor: 'Coordinator final turn after restart',
      });
      await flujo.ai.goOn('Confirmed: Q4-Board.', 'Confirmed by Rosa: Q4-Board.');
      flujo.ai.finishAll();
      await personasAtRest();
      await waitForAssistant(chatId, 'Confirmed by Rosa: Q4-Board.');
    },
  },
  {
    what: 'offers only real abilities — never internal memory upkeep or duplicate primary — in chat, meeting, and automation setup, and runs a chosen ability with memory across a restart',
    state: 'agent with memory before and after adding a specialist ability',
    run: async () => {
      const role = await rolesService.create({
        name: nextId('Accountant Role'),
        prompt: 'Handle general accounting questions.',
      });
      const { persona } = await personasService.create({
        name: 'Clara',
        mission: 'Keep accounting accurate.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('clara-ability-key'),
        initialMemories: [{ content: 'Our VAT rate for books is 7 percent.' }],
      });

      const setupServices = createSetupServices();
      // Before adding any specialist ability, startsOf must be empty and automation skills must have only main work
      const initialStarts = await setupServices.startsOf({ kind: 'memory', id: persona.id, name: 'Clara' });
      expect(initialStarts).toEqual([]);
      expect(skillsOf(await personasService.getComposition(persona.id)).map(s => s.key)).toEqual([undefined]);

      // Asking a chat to start at internal 'maintain_memory' is refused instead of hiding the chat as upkeep
      const badChatId = nextId('clara-bad-slot');
      await expect(
        flujo.api().sendMessage(badChatId, {
          clientId: 'bad-1',
          text: 'Should be refused',
          when: 'after',
          setup: {
            answerer: { kind: 'memory', id: persona.id, name: 'Clara' },
            apps: [],
            level: 'never',
            options: { startAt: 'maintain_memory' },
          },
        }),
      ).rejects.toThrow();

      // Add a real specialist ability "Tax Check"
      const taxFlow = newAgent('Tax Check', {
        name: 'Audit VAT',
        model: PLAYED_MODEL,
        instructions: 'SPECIALIST_TAX_CHECK_PROMPT: check VAT against remembered rates.',
      });
      expect((await flowService.addFlow(taxFlow)).success).toBe(true);

      const compBefore = await personasService.getComposition(persona.id);
      const compAfter = await personasService.addBehavior(persona.id, {
        expectedUpdatedAt: compBefore.expectedUpdatedAt,
        sourceFlowRef: taxFlow.id,
        mode: 'persona_copy',
      });
      const taxCard = compAfter.behaviorCards.find(c => c.name === 'Tax Check')!;
      expect(taxCard).toBeDefined();

      const startsWithSpecialist = await setupServices.startsOf({ kind: 'memory', id: persona.id, name: 'Clara' });
      expect(startsWithSpecialist).toEqual([{ id: taxCard.slotKey, name: 'Tax Check' }]);
      expect(skillsOf(compAfter).map(s => s.key)).toEqual([undefined, taxCard.slotKey]);

      // Chat with Clara using her "Tax Check" ability: she gets the specialist prompt, her memory, AND memory tools!
      const chatId = nextId('clara-tax-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'tax-1',
        text: 'Please remember our fiscal year closes on 30 September. Also check our book order clara-vat-q1',
        when: 'after',
        setup: {
          answerer: { kind: 'memory', id: persona.id, name: 'Clara' },
          apps: [],
          level: 'never',
          options: { startAt: taxCard.slotKey },
        },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('clara-vat-q1'), {
        waitingFor: 'Clara specialist ability turn',
      });
      const taxHeard = flujo.ai.told.find(t => t.includes('clara-vat-q1'))!;
      expect(taxHeard).toContain('SPECIALIST_TAX_CHECK_PROMPT');
      expect(taxHeard).toContain('Our VAT rate for books is 7 percent.');
      await flujo.ai.goOn('clara-vat-q1', [
        {
          name: 'remember',
          args: {
            content: 'Our fiscal year closes on 30 September.',
            user_words: 'Please remember our fiscal year closes on 30 September.',
            kind: 'semantic',
            scope: 'persona',
            confidence: 1,
            importance: 0.9,
          },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('Remembered, in the words of the user'), {
        waitingFor: 'Clara specialist turn after remember tool call',
      });
      await flujo.ai.goOn('Remembered, in the words of the user', 'Books use 7 percent VAT and fiscal year close is saved.');
      flujo.ai.finishAll();
      await personasAtRest();
      await waitForAssistant(chatId, 'Books use 7 percent VAT and fiscal year close is saved.');

      // Automation targeting Clara's "Tax Check" specialist ability runs with both the specialist prompt and memory
      await ensureSchedulerStarted();
      const taxScheduleRes = await plannedExecutionsService.create({
        ...inputOf(
          {
            ...draftOf(),
            ...doneBy({ kind: 'memory', id: persona.id, name: 'Clara' }, draftOf()),
            flowId: compAfter.core!.effectiveFlowRef,
            behaviorSlotKey: taxCard.slotKey,
            trigger: dailyAtQuietHour,
            prompt: 'Run quarterly VAT audit clara-tax-auto-1',
          },
          'Clara Tax Audit',
        ),
        saveConversations: true,
      });
      expect(taxScheduleRes.success).toBe(true);
      const taxSchedule = taxScheduleRes.execution!;
      try {
        flujo.ai.thinks = true;
        void plannedExecutionsService.runNow(taxSchedule.id);
        await waitUntil(() => flujo.ai.isThinkingAbout('clara-tax-auto-1'), {
          waitingFor: 'Clara specialist automation turn',
        });
        const autoHeard = flujo.ai.told.find(t => t.includes('clara-tax-auto-1'))!;
        expect(autoHeard).toContain('SPECIALIST_TAX_CHECK_PROMPT');
        expect(autoHeard).toContain('Our VAT rate for books is 7 percent.');
        await flujo.ai.goOn('clara-tax-auto-1', 'Quarterly VAT audit complete.');
        flujo.ai.finishAll();
        await personasAtRest();
      } finally {
        await cleanupAutomations([taxSchedule.id]);
      }

      // Meeting: internal 'maintain_memory' seat is rejected, while Clara's "Tax Check" seat runs with memory!
      const badMeetChatId = nextId('clara-bad-meet');
      await expect(
        flujo.api().sendMessage(badMeetChatId, {
          clientId: 'bad-meet-1',
          text: 'Should be refused',
          when: 'after',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: 'Meeting' },
            apps: [],
            level: 'never',
            meeting: {
              participants: [
                { id: 'mp-bad', name: 'Clara', personaId: persona.id, behaviorSlotKey: 'maintain_memory' },
                { id: 'mp-peer', name: 'Reviewer', modelId: PLAYED_MODEL.id },
              ],
              policy: { maxRounds: 1 },
            },
          },
        }),
      ).rejects.toThrow();

      const meetChatId = nextId('clara-tax-meet');
      await flujo.api().sendMessage(meetChatId, {
        clientId: 'meet-1',
        text: 'Review book VAT across borders clara-meet-vat-1',
        when: 'after',
        setup: {
          answerer: { kind: 'meeting', id: 'meeting', name: 'Meeting' },
          apps: [],
          level: 'never',
          meeting: {
            participants: [
              {
                id: 'mp-clara',
                name: 'Clara',
                personaId: persona.id,
                behaviorSlotKey: taxCard.slotKey,
                behaviorName: 'Tax Check',
              },
              { id: 'mp-peer', name: 'Reviewer', modelId: PLAYED_MODEL.id },
            ],
            policy: { maxRounds: 1 },
          },
        },
      });
      let finalMeetingStatus = '';
      await waitUntil(
        async () => {
          const rec = await flujo.api().meeting(meetChatId).catch(() => undefined);
          if (!rec || rec.status === 'draft' || rec.status === 'running') return false;
          finalMeetingStatus = rec.status;
          return true;
        },
        { waitingFor: 'specialist meeting round 1 to complete' },
      );
      expect(finalMeetingStatus).toBe('completed');
      const meetHeardByClara = flujo.ai.told.find(
        t => t.includes('clara-meet-vat-1') && t.includes('SPECIALIST_TAX_CHECK_PROMPT'),
      );
      expect(meetHeardByClara).toBeDefined();
      expect(meetHeardByClara!).toContain('Our VAT rate for books is 7 percent.');

      await restartFlujo();
      const listedIds = (await flujo.api().list({})).rows.map(r => r.id);
      expect(listedIds).toEqual(expect.arrayContaining([chatId, meetChatId]));
      const reopened = await flujo.api().openChat(chatId, {});
      expect(reopened.setup?.options?.startAt).toBe(taxCard.slotKey);
      const notesAfterRestart = await personasService.notes(persona.id, '');
      const allNoteContents = Object.values(notesAfterRestart.groups).flatMap(g => g.notes.map(n => n.note.content));
      expect(allNoteContents.some(c => c.includes('fiscal year closes on 30 September'))).toBe(true);
    },
  },
  {
    what: 'keeps a chat with an agent with memory forward-only in message menus, chat-list actions, and slash commands while allowing second opinions across a restart',
    state: 'resting chat with an agent with memory alongside a second AI',
    run: async () => {
      const altAi = await connectSecondAi(nextId('nora-critic'));
      const role = await rolesService.create({
        name: nextId('Contract Reviewer'),
        prompt: 'Review contracts carefully.',
      });
      const { persona } = await personasService.create({
        name: 'Nora',
        mission: 'Check renewal clauses.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('nora-forward-key'),
        initialMemories: [{ content: 'Standard notice window is 60 days.' }],
      });

      const chatId = nextId('nora-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'nora-1',
        text: 'Check clause 9 nora-q1',
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: 'Nora' }, apps: [], level: 'never' },
      });
      await flujo.ai.goOn('nora-q1', 'Clause 9 gives a 60-day notice window.');
      flujo.ai.finishAll();
      await personasAtRest();
      await waitForAssistant(chatId, 'Clause 9 gives a 60-day notice window.');

      const opened = await flujo.api().openChat(chatId, {});
      const assistantMsg = opened.messages.find(m => m.role === 'assistant')!;
      expect(assistantMsg).toBeDefined();

      // 1) Message "More" menu in a forward-only Persona chat omits 'leave-out'/'take-in' (which server refuses with 409)
      const personaMenu = messageMenuActions({ message: assistantMsg, isMine: false, onlyForward: true });
      expect(personaMenu).not.toContain('leave-out');
      expect(personaMenu).not.toContain('take-in');
      expect(personaMenu).toContain('compare');
      await expect(flujo.api().leaveOut(chatId, assistantMsg.id, true)).rejects.toThrow();

      // 2) Chat list row carries personaId so row menu omits 'duplicate' (which server refuses with 409)
      const list = await flujo.api().list({});
      const noraRow = list.rows.find(r => r.id === chatId)!;
      expect(noraRow.personaId).toBe(persona.id);
      expect(actionsFor([noraRow]).has('duplicate')).toBe(false);
      await expect(flujo.api().branchChat(chatId, assistantMsg.id, nextId('nora-copy'))).rejects.toThrow();

      // 3) Slash commands disable /fork, /compact, and /ultrateam on Persona chats, while /goal creates an ongoing Persona goal
      const slash = createChatSlashCommands(
        {
          conversationId: chatId,
          title: noraRow.title,
          personaId: persona.id,
          personaName: 'Nora',
          readOnly: false,
          messageCount: opened.messages.length,
          runState: 'idle',
          queuedCount: 0,
        },
        {
          startNewConversation: async () => undefined,
          forkConversation: async () => null,
        },
        {
          createGoal: (id, input) => personasService.createWorkItem(id, input),
          getGoal: (id, workId) => personasService.getWorkItem(id, workId),
          listGoals: (id) => personasService.listWorkItems(id),
          requestCompaction: (id) => chatService.requestCompaction(id),
          getChatGoal: (id) => chatService.getChatGoal(id),
          setChatGoal: (id, text) => chatService.setChatGoal(id, text),
          updateChatGoal: (id, action) => chatService.updateChatGoal(id, action),
          clearChatGoal: (id) => chatService.clearChatGoal(id),
          newId: () => randomUUID(),
        },
        {
          t: (key, values) => translate('en', key, values),
          tp: (key, count, values) => translatePlural('en', key, count, values),
          formatNumber: (value) => formatNumber('en', value),
        },
      );
      expect(slash.availability('fork').available).toBe(false);
      expect(slash.availability('compact').available).toBe(false);
      expect(slash.availability('ultrateam').available).toBe(false);
      expect(slash.availability('goal').available).toBe(true);

      // 4) Second opinion ("Compare") from another AI works on a Persona chat and survives a restart
      flujo.ai.thinks = true;
      await flujo.api().askAnotherAi(chatId, assistantMsg.id, {
        answerers: [{ kind: 'ai', id: altAi.id, name: altAi.name }],
        question: 'Anything else to check in clause 9 nora-opinion-q?',
      });
      await flujo.ai.goOn('nora-opinion-q', 'Second opinion: also verify automatic evergreen renewal.');
      flujo.ai.finishAll();
      await waitUntil(async () => {
        const snap = await flujo.api().openChat(chatId, {});
        return snap.messages.some(m => JSON.stringify(m.content).includes('evergreen renewal'));
      }, { waitingFor: 'second opinion to appear in Nora chat' });

      await restartFlujo();
      const afterRestart = await flujo.api().openChat(chatId, {});
      expect(afterRestart.messages.some(m => JSON.stringify(m.content).includes('evergreen renewal'))).toBe(true);
      const noraRowAfterRestart = (await flujo.api().list({})).rows.find(r => r.id === chatId)!;
      expect(actionsFor([noraRowAfterRestart]).has('duplicate')).toBe(false);
    },
  },
  {
    what: 'calls an agent with memory as a helper inside a workflow script with its memory intact and never hints \"<Name> Core\" on typos',
    state: 'background workflow calling an agent with memory by name and id across a restart',
    run: async () => {
      const role = await rolesService.create({
        name: nextId('Release Keeper'),
        prompt: 'Keep track of release freeze dates.',
      });
      const { persona } = await personasService.create({
        name: 'Vera',
        mission: 'Guard release freeze rules.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('vera-workflow-key'),
        initialMemories: [{ content: 'Code freeze begins every Thursday at 18:00 UTC.' }],
      });

      const chatId = nextId('vera-wf-chat');
      await workflowService.setChatUltracode(chatId, 'on');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'wf-1',
        text: 'ultracode check freeze rules with Vera vera-wf-start',
        when: 'after',
        setup: { answerer: { kind: 'ai', id: PLAYED_MODEL.id, name: PLAYED_MODEL.name }, apps: [], level: 'never' },
      });

      await waitUntil(() => flujo.ai.isThinkingAbout('vera-wf-start'), {
        waitingFor: 'workflow host turn to reach AI',
      });
      await flujo.ai.goOn('vera-wf-start', [
        {
          name: 'run_workflow',
          args: {
            script: `export const meta = { name: 'Check Freeze Rules', phases: [{ title: 'Ask Vera' }] };
phase('Ask Vera');
const missed = await agent('Typo check', { flow: 'Ver', label: 'Typo' });
const byName = await agent('When does code freeze start vera-helper-1?', { flow: 'Vera', label: 'Ask Vera' });
const byId = await agent('Confirm freeze day vera-helper-2?', { flow: '${persona.id}', label: 'Confirm Vera' });
return { missed, byName, byId };`,
          },
        },
      ]);

      await waitUntil(() => flujo.ai.isThinkingAbout('The workflow runs in the background'), {
        waitingFor: 'workflow host turn after run_workflow result',
      });
      await flujo.ai.goOn('The workflow runs in the background', 'Running the freeze check workflow.');

      await waitUntil(
        () => flujo.ai.told.some(t => t.includes('vera-helper-1') && !t.includes('vera-wf-start')),
        { waitingFor: 'Vera workflow helper 1 to receive question' },
      );
      const helper1Prompt = flujo.ai.told.find(t => t.includes('vera-helper-1') && !t.includes('vera-wf-start'))!;
      expect(helper1Prompt).toContain('Code freeze begins every Thursday at 18:00 UTC.');
      await flujo.ai.goOn('Code freeze begins every Thursday at 18:00 UTC.', 'Thursday at 18:00 UTC.');
      // Vera's post-activity memory maintenance runs between her two activities while flujo.ai.thinks is true
      await flujo.ai.goOn('Thursday at 18:00 UTC.', 'No new notes.');

      await waitUntil(
        () => flujo.ai.told.some(t => t.includes('vera-helper-2') && !t.includes('vera-wf-start')),
        { waitingFor: 'Vera workflow helper 2 to receive question' },
      );
      expect(flujo.ai.told.find(t => t.includes('vera-helper-2') && !t.includes('vera-wf-start'))!).toContain(
        'Code freeze begins every Thursday at 18:00 UTC.',
      );
      await flujo.ai.goOn('Code freeze begins every Thursday at 18:00 UTC.', 'Confirmed: Thursday.');

      await waitUntil(() => flujo.ai.isThinkingAbout('Thursday at 18:00 UTC.'), {
        waitingFor: 'workflow result delivered back to host chat',
      });
      await flujo.ai.goOn('Thursday at 18:00 UTC.', 'Vera confirmed code freeze is Thursday at 18:00 UTC.');
      flujo.ai.finishAll();
      await personasAtRest();

      const runs = await workflowService.listRuns(chatId);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        status: 'completed',
        result: {
          missed: null,
          byName: 'Thursday at 18:00 UTC.',
          byId: 'Confirmed: Thursday.',
        },
      });
      const typoCall = runs[0]!.helpers.find(c => c.label === 'Typo');
      expect(typoCall?.error).toContain('Vera');
      expect(typoCall?.error).not.toContain('Vera Core');

      await restartFlujo();
      const runsAfterRestart = await workflowService.listRuns(chatId);
      expect(runsAfterRestart[0]).toMatchObject({
        status: 'completed',
        result: {
          missed: null,
          byName: 'Thursday at 18:00 UTC.',
          byId: 'Confirmed: Thursday.',
        },
      });
    },
  },
];

describe('everyday work with agents with memory', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
