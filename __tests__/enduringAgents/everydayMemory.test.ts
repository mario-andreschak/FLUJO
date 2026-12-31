/**
 * Everyday combinations with agents with memory (Personas):
 * the page's own code and services against the real FLUJO server, real runs and real files,
 * with a played AI and restarts in between.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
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
import { trashService } from '@/frontend/services/trash';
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

/** Every chat of the list: what works or waits for a person stands in a group of its own above the others. */
async function listedChats() {
  const { rows, groups } = await flujo.api().list({});
  return [...groups.needsYou, ...groups.working, ...groups.automations, ...rows];
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  flowService.forgetFlows();
  pageMcp.clearToolsCache();
  pageMcp.clearCapabilitiesCache();
  await ensureSchedulerStarted();
  await flujo
    .part<typeof import('@/backend/services/pendingInputs/goOnAfterRestart')>(
      'backend/services/pendingInputs/goOnAfterRestart',
    )
    .goOnAfterRestart({ full: true });
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    )
    .reconcilePersonaFlowDispatches({ waitForIdle: false });
  const chats = flujo.part<typeof import('@/backend/execution/flow/conversationIndex')>('backend/execution/flow/conversationIndex');
  await waitUntil(async () => !(await chats.openConversationIndex()).isReading, { waitingFor: 'all chats to be read again' });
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
  const maintenance = flujo.part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
    'backend/services/enduringAgents/behaviorMaintenance',
  );
  await maintenance.admitMissedBehaviorMaintenanceRuns();
  await maintenance.reconcileBehaviorMaintenanceRuns();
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
  await personasAtRest();
});

afterAll(async () => {
  await personasAtRest().catch(() => undefined);
  await (globalThis as { __flujo_init_promise?: Promise<void> }).__flujo_init_promise?.catch(() => undefined);
  await flujo.close();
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

        const listedRow = (await listedChats()).find(r => r.id === chatId);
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
    what: 'tells an agent with memory at once when the one it asks is waiting for this very answer, instead of both waiting for each other',
    state: 'two agents with memory that ask each other back, directly and through an agent without memory, and one that asks itself',
    run: async () => {
      const role = await rolesService.create({ name: nextId('Colleague'), prompt: 'Ask your colleagues.' });
      const withFlujo = async (name: string) => {
        const { persona } = await personasService.create({
          name, mission: 'Work with colleagues.', roleVersionId: role.currentVersionId, idempotencyKey: nextId('colleague'),
        });
        await personasService.grantApp(persona.id, { mcpServerName: 'flujo' });
        return persona;
      };
      const [nora, otto] = [await withFlujo(nextId('Nora')), await withFlujo(nextId('Otto'))];
      const messenger = newAgent(nextId('Messenger'), {
        name: 'Ask', model: PLAYED_MODEL, instructions: 'Ask whom you are told to ask.',
        apps: [{ server: 'flujo', name: 'FLUJO', tools: ['execute_flow'] }],
      });
      expect((await flowService.addFlow(messenger)).success).toBe(true);
      const ask = (flow: string, input: string) => [{ name: encodedTool('flujo', 'execute_flow'), args: { flow, input } }];
      const hears = async (words: string) => {
        await waitUntil(() => flujo.ai.isThinkingAbout(words), { waitingFor: `an agent to hear "${words}"` });
      };

      const chatId = nextId('nora-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'nora-1', text: 'Plan the week plan-1', when: 'after',
        setup: { answerer: { kind: 'memory', id: nora.id, name: nora.name }, apps: [], level: 'never' },
      });
      await hears('plan-1');
      await flujo.ai.goOn('plan-1', ask(nora.name, 'ask-myself-1'));
      await hears('cannot answer now');
      await flujo.ai.goOn('cannot answer now', ask(otto.name, 'to-otto-1'));
      await hears('to-otto-1');
      await flujo.ai.goOn('to-otto-1', ask(nora.name, 'back-to-nora-1'));
      await hears('cannot answer now');
      await flujo.ai.goOn('to-otto-1', ask(messenger.name, 'to-messenger-1'));
      await hears('to-messenger-1');
      await flujo.ai.goOn('to-messenger-1', ask(nora.name, 'messenger-to-nora-1'));
      await hears('cannot answer now');
      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>('backend/execution/flow/helperAgents/startHelper');
      const { FlowExecutor } = flujo.part<typeof import('@/backend/execution/flow/FlowExecutor')>('backend/execution/flow/FlowExecutor');
      const parentConversationId = [...FlowExecutor.conversationStates.values()].find(({ flowId }) => flowId === messenger.id)!.conversationId!;
      expect(await flujo.withApps(() => startHelper({ parentConversationId, prompt: 'nora-helps-1', flow: nora.id, deliverToParent: false })))
        .toMatchObject({ status: 'failed', error: expect.stringContaining('cannot answer now') });
      const helped = flujo.withApps(() => startHelper({ parentConversationId, prompt: 'to-helper-1', deliverToParent: false }));
      await hears('to-helper-1');
      await flujo.ai.goOn('to-helper-1', ask(nora.name, 'helper-to-nora-1'));
      await waitUntil(() => flujo.ai.thinkersAbout('cannot answer now') === 2, { waitingFor: 'the helper to hear that Nora cannot answer' });
      await flujo.ai.goOn('to-helper-1', 'helper-done-1');
      expect(await helped).toMatchObject({ status: 'completed' });
      await flujo.ai.goOn('to-messenger-1', 'messenger-done-1');
      await hears('messenger-done-1');
      await flujo.ai.goOn('to-otto-1', 'otto-done-1');
      await hears('otto-done-1');
      await flujo.ai.goOn('otto-done-1', 'The week is planned.');
      await waitForAssistant(chatId, 'The week is planned.');
      flujo.ai.finishAll();
      await personasAtRest();
      const reachedNora = flujo.ai.told.filter(told => /ask-myself-1|back-to-nora-1|messenger-to-nora-1|helper-to-nora-1|nora-helps-1/.test(told) && !/plan-1|to-otto-1|to-messenger-1|to-helper-1/.test(told));
      expect(reachedNora).toEqual([]);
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
            tools: ['discover_capabilities', 'explain_flow', 'read_flow', 'execute_flow'],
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

      await flujo.ai.goOn('# Rosa', [
        {
          name: encodedTool('flujo', 'read_flow'),
          args: { flow: 'Rosa' },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('\\"hasMemory\\": true'), {
        waitingFor: 'Coordinator to receive read_flow definition for Rosa',
      });
      expect(flujo.ai.told.at(-1)!).toContain(`\\"id\\": \\"${persona.id}\\"`);
      expect(flujo.ai.told.at(-1)!).toContain('\\"name\\": \\"Rosa\\"');
      expect(flujo.ai.told.at(-1)!).not.toContain('Rosa Core');

      // Typo check: calling execute_flow with "Rosx" never leaks "Rosa Core"
      await flujo.ai.goOn('\\"hasMemory\\": true', [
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

      // When Rosa stops at a Human step during execute_flow, execute_flow hands the waiting run over instead of hanging
      const rosaComp = await personasService.getComposition(persona.id);
      const rosaCore = (await flowService.readFlow(rosaComp.core!.effectiveFlowRef))!;
      const rosaCoreWithHuman = structuredClone(rosaCore);
      const rosaStart = rosaCoreWithHuman.nodes.find(n => n.type === 'start')!;
      const rosaStep = rosaCoreWithHuman.nodes.find(n => n.type === 'process')!;
      rosaCoreWithHuman.nodes.push({
        id: 'ask-vault',
        type: 'human',
        position: { x: 250, y: 120 },
        data: {
          type: 'human',
          label: 'Vault Choice',
          properties: {
            mode: 'input',
            prompt: 'Which archive vault should Rosa seal?',
            outputVariable: 'vaultChoice',
            fields: [{ name: 'vault', label: 'Vault', type: 'choice', options: ['Vault East', 'Vault West'], required: true }],
          },
        },
      });
      rosaCoreWithHuman.edges = [
        ...rosaCoreWithHuman.edges.filter(e => !(e.source === rosaStart.id && e.target === rosaStep.id)),
        { id: 'edge-start-vault', source: rosaStart.id, target: 'ask-vault', data: { edgeType: 'standard' } },
        { id: 'edge-vault-process', source: 'ask-vault', target: rosaStep.id, data: { edgeType: 'standard' } },
      ];
      await flowService.saveChanges(rosaCore, rosaCoreWithHuman);

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'coord-3',
        text: 'Ask Rosa which archive vault to seal coord-ask-3',
        when: 'after',
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('coord-ask-3'), {
        waitingFor: 'Coordinator turn 3',
      });
      await flujo.ai.goOn('coord-ask-3', [
        {
          name: encodedTool('flujo', 'execute_flow'),
          args: { flow: 'Rosa', input: 'Seal archive vault rosa-pause-q' },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('waiting for a person'), {
        waitingFor: 'Coordinator to receive immediate handoff when Rosa stops at a Human step',
      });
      await flujo.ai.goOn('waiting for a person', 'Rosa is waiting for your vault choice.');
      await waitForAssistant(chatId, 'Rosa is waiting for your vault choice.');

      let rosaTaskId = '';
      let rosaTaskDigest = '';
      await waitUntil(async () => {
        const matter = (await flujo.api().needsYou()).matters.find(
          item => item.kind === 'task' && item.text.includes('Which archive vault should Rosa seal?'),
        );
        if (matter) {
          rosaTaskId = matter.id;
          rosaTaskDigest = (matter as { options?: { digest?: string } }).options?.digest ?? '';
        }
        return Boolean(rosaTaskDigest);
      }, { waitingFor: 'Rosa Human step in Needs you' });
      const talkBeforeAnswer = (await talkOf(chatId)).length;
      flujo.ai.thinks = false;
      await flujo.api().answerMatter(rosaTaskId, {
        action: 'submit',
        digest: rosaTaskDigest,
        value: { vault: 'Vault East' },
      });
      await waitUntil(async () => {
        const snap = await flujo.api().openChat(chatId, { limit: 500 });
        return snap.messages.length >= talkBeforeAnswer + 2
          && JSON.stringify(snap.messages).includes('[Agent result from Rosa (')
          && !snap.run;
      }, { waitingFor: 'Coordinator chat to receive Rosa completed answer and finish' });
      await personasAtRest();
      await flujo.rest();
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
      const initialComp = await personasService.getComposition(persona.id);
      expect(skillsOf(initialComp).map(s => s.key)).toEqual([undefined]);
      // Legacy composition without `core` (only `primary` and `maintain_memory` behaviorCards) stays ready without duplicate primary
      expect(skillsOf({ ...initialComp, core: undefined, coreFlowRef: undefined })).toEqual([
        {
          flowId: initialComp.behaviorCards.find(c => c.slotKey === 'primary')!.effectiveFlowRef ?? '',
          isReady: true,
        },
      ]);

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

      // Automation targeting internal 'maintain_memory' is refused on the server, while "Tax Check" runs with memory
      await ensureSchedulerStarted();
      const badAutoRes = await plannedExecutionsService.create({
        ...inputOf(
          {
            ...draftOf(),
            ...doneBy({ kind: 'memory', id: persona.id, name: 'Clara' }, draftOf()),
            flowId: compAfter.core!.effectiveFlowRef,
            behaviorSlotKey: 'maintain_memory',
            trigger: dailyAtQuietHour,
            prompt: 'Should be refused',
          },
          'Bad Upkeep Schedule',
        ),
      });
      expect(badAutoRes.success).toBe(false);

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

      await waitUntil(async () => (await flujo.api().list({})).rows.some(({ id }) => id === meetChatId), {
        waitingFor: 'the chat of the meeting to come to rest',
      });
      await restartFlujo();
      const listedIds = (await listedChats()).map(r => r.id);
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
      expect(messageMenuActions({ message: assistantMsg, isMine: false, meeting: {} })).not.toContain('leave-out');
      await expect(flujo.api().leaveOut(chatId, assistantMsg.id, true)).rejects.toThrow();

      // 2) Chat list row says that an agent with memory answers, so row menu omits 'duplicate' (which server refuses with 409)
      const list = await flujo.api().list({});
      const noraRow = list.rows.find(r => r.id === chatId)!;
      expect(noraRow.withMemory).toBe(true);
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
      const noraRowAfterRestart = (await listedChats()).find(r => r.id === chatId)!;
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

      const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-vera-proj-'));
      try {
        const projectsPart = flujo.part<typeof import('@/backend/services/projects/projectStore')>(
          'backend/services/projects/projectStore',
        );
        const registeredProject = await projectsPart.addProject(projectDir);

        const chatId = nextId('vera-wf-chat');
        await workflowService.setChatUltracode(chatId, 'on');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'wf-1',
          text: 'ultracode check freeze rules with Vera vera-wf-start',
          when: 'after',
          setup: {
            answerer: { kind: 'ai', id: PLAYED_MODEL.id, name: PLAYED_MODEL.name },
            apps: [],
            level: 'never',
            folder: { path: registeredProject, name: path.basename(registeredProject) },
          },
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
const byName = await agent('When does code freeze start vera-helper-1?', { flow: 'Vera', label: 'Ask Vera', checklist: ['Verify Thursday freeze'] });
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

        const askVeraCall = runs[0]!.helpers.find(c => c.label === 'Ask Vera')!;
        expect(askVeraCall.childConversationId).toBeDefined();
        const helperFolder = await projectsPart.folderOfWork(askVeraCall.childConversationId!);
        expect(helperFolder).toBe(registeredProject);
        const helperOpened = await flujo.api().openChat(askVeraCall.childConversationId!, {});
        expect(helperOpened.todos?.map(item => item.content)).toContain('Verify Thursday freeze');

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
      } finally {
        await fs.rm(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  },
  {
    what: 'resumes a saved creation draft after a restart, chats in three chats at once with files, walks the full note lifecycle, recalls past 1,050 notes and the 40 KB prompt budget, and remembers user words in a 1,050-message chat',
    state: 'agent with memory made from a template with a suggested app, >1,000 notes (>40 KB pinned), and a >1,000-message chat across restarts',
    run: async () => {
      const appName = nextId('maya-app');
      await connectApp(appName, 'maya-suggested-ok');
      const role = await rolesService.create({
        name: nextId('Research Lead'),
        prompt: 'Keep clean research notes.',
        suggestedApps: [{ mcpServerName: appName }],
      });

      // 1) Save unfinished creation draft, restart FLUJO, verify draft survived, check readiness, and finish creation
      const draftId = nextId('maya-draft');
      await personasService.updateDraft(draftId, {
        payload: {
          step: 2,
          name: 'Maya',
          mission: 'Curate lab findings.',
          avatarUrl: '',
          roleVersionId: role.currentVersionId,
          coreFlowRef: '',
          behaviorFlowRefs: [],
          appRefs: [],
          appsEdited: false,
          memories: ['Lab freezer B stays at -80C.'],
          idempotencyKey: draftId,
        },
      });
      await restartFlujo();
      const savedDraft = (await personasService.listDrafts()).find(d => d.id === draftId);
      expect(savedDraft?.payload).toMatchObject({ name: 'Maya', mission: 'Curate lab findings.' });
      expect(await personasService.creationReadiness(role.currentVersionId)).toMatchObject({ state: 'ready' });

      const { persona, appGrants } = await personasService.create({
        name: 'Maya',
        mission: 'Curate lab findings.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: draftId,
        initialMemories: [{ content: 'Lab freezer B stays at -80C.' }],
      });
      expect(appGrants.map(g => g.mcpServerName)).toContain(appName);
      expect((await personasService.listDrafts()).some(d => d.id === draftId)).toBe(false);

      // 2) Three chats at once (two with uploaded files) queued and answered without losing files or words
      const fileA = await uploadFile('assay-a.txt', 'ASSAY_ALPHA_441');
      const fileB = await uploadFile('assay-b.txt', 'ASSAY_BETA_882');
      const [chat1, chat2, chat3] = [nextId('maya-c1'), nextId('maya-c2'), nextId('maya-c3')];
      const mayaSetup = { answerer: { kind: 'memory' as const, id: persona.id, name: 'Maya' }, apps: [], level: 'never' as const };
      flujo.ai.thinks = true;
      await Promise.all([
        flujo.api().sendMessage(chat1, { clientId: 'm1', text: 'Read file one maya-sim-1', files: [fileA], when: 'after', setup: mayaSetup }),
        flujo.api().sendMessage(chat2, { clientId: 'm2', text: 'Read file two maya-sim-2', files: [fileB], when: 'after', setup: mayaSetup }),
        flujo.api().sendMessage(chat3, { clientId: 'm3', text: 'Propose candidate note maya-sim-3', when: 'after', setup: mayaSetup }),
      ]);
      flujo.ai.finishAll();
      await personasAtRest();
      expect(flujo.ai.told.some(t => t.includes('maya-sim-1') && t.includes('ASSAY_ALPHA_441'))).toBe(true);
      expect(flujo.ai.told.some(t => t.includes('maya-sim-2') && t.includes('ASSAY_BETA_882'))).toBe(true);
      expect(flujo.ai.told.some(t => t.includes('maya-sim-3'))).toBe(true);

      // 3) Candidate note in chat3 -> review in Needs you ('keep'), plus forget/restore, correct, pin/unpin, copies, conflict + reopen, auto-confirm
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat3, {
        clientId: 'm4',
        text: 'Infer centrifuge speed from the log maya-cand-q',
        when: 'after',
        setup: mayaSetup,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('maya-cand-q'), { waitingFor: 'Maya candidate turn' });
      await flujo.ai.goOn('maya-cand-q', [
        {
          name: 'remember',
          args: {
            content: 'Centrifuge rotor limit is 12000 rpm.',
            kind: 'semantic',
            scope: 'persona',
            confidence: 0.85,
            importance: 0.8,
          },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('12000 rpm'), { waitingFor: 'Maya candidate remember result' });
      await flujo.ai.goOn('12000 rpm', 'I noted the 12000 rpm limit for your review.');
      flujo.ai.finishAll();
      await personasAtRest();

      let noteMatterId = '';
      await waitUntil(async () => {
        const m = (await flujo.api().needsYou()).matters.find(
          x => x.kind === 'note' && x.chat === chat3 && x.text.includes('12000 rpm'),
        );
        if (m) noteMatterId = m.id;
        return Boolean(noteMatterId);
      }, { waitingFor: 'candidate note in Needs you' });
      await flujo.api().answerMatter(noteMatterId, { action: 'keep' });

      const afterKeep = await personasService.notes(persona.id, 'remembered=20&important=20');
      const keptNote = afterKeep.groups.remembered.notes.find(n => n.note.content.includes('12000 rpm'))!.note;
      expect(keptNote.status).toBe('active');

      const corrected = await personasService.correctMemory(persona.id, keptNote, 'Centrifuge rotor limit is 14000 rpm.');
      expect(corrected.content).toBe('Centrifuge rotor limit is 14000 rpm.');
      await personasService.pinMemory(persona.id, corrected.id, true);
      expect(
        (await personasService.notes(persona.id, 'important=20')).groups.important.notes.some(n => n.note.id === corrected.id),
      ).toBe(true);
      await personasService.pinMemory(persona.id, corrected.id, false);
      await personasService.forgetMemory(persona.id, corrected.id);
      expect((await personasService.notes(persona.id, 'forgotten=20')).groups.forgotten.notes.some(n => n.note.id === corrected.id)).toBe(true);
      const restored = await personasService.restoreMemory(persona.id, corrected.id, false);
      expect(restored.status).toBe('active');

      // Duplicate copies detection & contradiction resolution + undo
      await personasService.createMemory(persona.id, {
        requestId: nextId('mem_copy_long'),
        content: 'Weekly backup runs every Sunday at 03:00 in Frankfurt.',
      });
      await personasService.createMemory(persona.id, {
        requestId: nextId('mem_copy_short'),
        content: 'Weekly backup runs Sunday at 03:00.',
      });
      const copyGroups = await personasService.noteCopies(persona.id);
      expect(copyGroups.some(g => g.some(n => n.content.includes('Frankfurt')))).toBe(true);

      const storePart = flujo.part<typeof import('@/backend/services/enduringAgents/store')>(
        'backend/services/enduringAgents/store',
      );
      const leftConflict = await personasService.createMemory(persona.id, {
        requestId: nextId('mem_conf_l'),
        content: 'Friday releases are permitted.',
      });
      const rightConflict = await personasService.createMemory(persona.id, {
        requestId: nextId('mem_conf_r'),
        content: 'Friday releases are forbidden.',
      });
      await storePart.saveMemoryItems(persona.id, [
        { ...leftConflict, conflictsWith: [rightConflict.id], updatedAt: leftConflict.updatedAt + 1 },
        { ...rightConflict, conflictsWith: [leftConflict.id], updatedAt: rightConflict.updatedAt + 1 },
      ]);
      const resolution = await personasService.resolveMemoryConflict(persona.id, leftConflict.id, {
        counterpartId: rightConflict.id,
        action: 'keep_left',
        reason: 'Policy updated this quarter.',
      });
      expect(resolution.right.status).toBe('superseded');
      const reopenedConflict = await personasService.reopenMemoryConflict(persona.id, leftConflict.id, resolution.resolutionId);
      expect(reopenedConflict.conflictsWith).toContain(rightConflict.id);

      await personasService.setConfirmsByItself(true);
      expect(await personasService.confirmsByItself()).toBe(true);
      await personasService.setConfirmsByItself(false);

      // 4) Seed >1,050 notes with >40 KB pinned core memory so prompt truncates and Maya uses `recall` to find left-out note #1042
      const now = Date.now();
      const bulkNotes = Array.from({ length: 1_050 }, (_, idx) => ({
        schemaVersion: 1 as const,
        id: `memory_maya_bulk_${idx}`,
        personaId: persona.id,
        kind: 'semantic' as const,
        scope: 'persona' as const,
        status: 'active' as const,
        content: idx === 1042
          ? `Pinned rule 1042 needle-1042: ${'p'.repeat(350)} cold-room passcode is 77-DELTA`
          : `Pinned rule ${idx}: calibration baseline ${idx} ${'x'.repeat(350)}`,
        confidence: 1,
        importance: 0.8,
        sourceRefs: [{ kind: 'user_statement' as const, id: `bulk-src-${idx}` }],
        trust: 'explicit_user' as const,
        createdAt: now + idx,
        updatedAt: now + idx,
      }));
      await storePart.saveMemoryItems(persona.id, bulkNotes);
      const pinnedIds = [
        ...bulkNotes.slice(0, 125).map(n => n.id),
        'memory_maya_bulk_1042',
      ];
      const compForPin = await personasService.getComposition(persona.id);
      await personasService.updateComposition(persona.id, {
        expectedUpdatedAt: compForPin.expectedUpdatedAt,
        memoryRefs: pinnedIds,
      });

      const searched = await personasService.notes(persona.id, 'q=needle-1042&important=20&remembered=20');
      expect(
        [...searched.groups.important.notes, ...searched.groups.remembered.notes].some(n =>
          n.note.content.includes('77-DELTA'),
        ),
      ).toBe(true);

      const recallChat = nextId('maya-recall-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(recallChat, {
        clientId: 'rec-1',
        text: 'What is the cold-room passcode from needle-1042 maya-recall-q?',
        when: 'after',
        setup: mayaSetup,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('maya-recall-q'), {
        waitingFor: 'Maya truncated core memory prompt',
      });
      const truncatedPrompt = flujo.ai.told.find(t => t.includes('maya-recall-q'))!;
      expect(truncatedPrompt).toContain('more curated notes did not fit here.');
      expect(truncatedPrompt).not.toContain('77-DELTA');
      await flujo.ai.goOn('maya-recall-q', [{ name: 'recall', args: { query: 'needle-1042' } }]);
      await waitUntil(() => flujo.ai.isThinkingAbout('77-DELTA'), {
        waitingFor: 'Maya recall result with 77-DELTA',
      });
      await flujo.ai.goOn('77-DELTA', 'The cold-room passcode is 77-DELTA.');
      flujo.ai.finishAll();
      await personasAtRest();
      await waitForAssistant(recallChat, 'The cold-room passcode is 77-DELTA.');

      // 5) >1,050-message Persona chat segmented on disk across restart -> `remember` with `user_words` finds person's sentence!
      const longChatId = nextId('maya-1050-chat');
      const convFiles = flujo.part<typeof import('@/backend/execution/flow/conversationFiles')>(
        'backend/execution/flow/conversationFiles',
      );
      const summaryStore = flujo.part<typeof import('@/backend/execution/flow/conversationSummaryStore')>(
        'backend/execution/flow/conversationSummaryStore',
      );
      const longMessages = Array.from({ length: 1_056 }, (_, idx) => ({
        id: `long-msg-${idx}`,
        role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: idx % 2 === 0 ? `Earlier lab question ${idx}` : `Earlier lab answer ${idx}`,
        timestamp: now - 2_000_000 + idx * 1_000,
      }));
      const longState = {
        conversationId: longChatId,
        title: 'Maya Long Archive',
        flowId: '',
        personaTargetId: persona.id,
        source: 'chat' as const,
        status: 'completed' as const,
        trackingInfo: { executionId: `exec-${longChatId}`, startTime: now - 2_000_000, nodeExecutionTracker: [] },
        messages: longMessages,
        createdAt: now - 2_000_000,
        updatedAt: now - 10_000,
      };
      await convFiles.saveConversationFile(longChatId, longState);
      await summaryStore.persistConversationSummary(longChatId, longState as never);

      await restartFlujo();
      const openedLong = await flujo.api().openChat(longChatId, { limit: 40 });
      expect(openedLong.begin).toBeFalsy();
      expect(openedLong.messages).toHaveLength(40);

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(longChatId, {
        clientId: 'long-new-1',
        text: 'Please remember our archive shelf is B-19. maya-long-turn',
        when: 'after',
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('maya-long-turn'), {
        waitingFor: 'Maya turn in 1,056-message chat after restart',
      });
      await flujo.ai.goOn('maya-long-turn', [
        {
          name: 'remember',
          args: {
            content: 'Our archive shelf is B-19.',
            user_words: 'Please remember our archive shelf is B-19.',
            kind: 'semantic',
            scope: 'persona',
            confidence: 1,
            importance: 0.9,
          },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('Remembered, in the words of the user'), {
        waitingFor: 'remember user_words in 1,056-message chat',
      });
      await flujo.ai.goOn('Remembered, in the words of the user', 'Saved archive shelf B-19.');
      flujo.ai.finishAll();
      await personasAtRest();
      await waitForAssistant(longChatId, 'Saved archive shelf B-19.');
      const shelfSearch = await personasService.notes(persona.id, 'q=B-19&remembered=20');
      expect(shelfSearch.groups.remembered.notes.some(n => n.note.content.includes('B-19'))).toBe(true);
    },
  },
  {
    what: 'handles tasks for now, due tomorrow after a week offline, two tasks wanting the agent at once with reordering and dependencies, pause/stop/retry/delete-and-restore, a question in Needs you across a restart, an ongoing goal across a day change, and history inspection',
    state: 'busy agent with memory juggling queued tasks, overdue deadlines, human questions, and multi-day goals across restarts',
    run: async () => {
      const role = await rolesService.create({
        name: nextId('Operations Steward'),
        prompt: 'Carry out assigned tasks and report verified outcomes.',
      });
      const { persona } = await personasService.create({
        name: 'Theo',
        mission: 'Run daily operations reliably.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('theo-ops-key'),
        initialMemories: [{ content: 'Warehouse dock 3 opens at 07:00.' }],
      });

      // 1) Hold Theo busy in a chat where he asks a `question` -> appears in Needs you AND survives a FLUJO restart!
      const askChatId = nextId('theo-ask-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(askChatId, {
        clientId: 'theo-q-1',
        text: 'Prepare dock schedule theo-dock-ask',
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: 'Theo' }, apps: [], level: 'never' },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('theo-dock-ask'), { waitingFor: 'Theo ask chat turn' });

      // While Theo is busy, create two tasks wanting him at once + a dependent task + a task due tomorrow!
      const baseNow = Date.now();
      const task1 = await personasService.createWorkItem(persona.id, {
        title: 'Task Alpha theo-task-alpha',
        description: 'Inspect forklift battery bay.',
        priority: 'normal',
        dependencyIds: [],
      });
      const task2 = await personasService.createWorkItem(persona.id, {
        title: 'Task Beta theo-task-beta',
        description: 'Count pallet wrap rolls.',
        priority: 'normal',
        dependencyIds: [],
      });
      const dependentTask = await personasService.createWorkItem(persona.id, {
        title: 'Task Gamma Dependent',
        description: 'Order replacement batteries after Alpha.',
        priority: 'normal',
        dependencyIds: [task1.id],
      });
      const tomorrowDeadline = baseNow + 24 * 60 * 60 * 1_000;
      const tomorrowTask = await personasService.createWorkItem(persona.id, {
        title: 'Task Tomorrow Shipment',
        description: 'Confirm Friday carrier manifest.',
        priority: 'normal',
        dependencyIds: [],
        deadline: tomorrowDeadline,
      });

      await personasService.assignWorkItem(persona.id, task1.id, { idempotencyKey: nextId('assign-alpha') });
      await personasService.assignWorkItem(persona.id, task2.id, { idempotencyKey: nextId('assign-beta') });

      // Reorder the two queued tasks: move Task Beta earlier than Task Alpha!
      const moved = await personasService.controlWorkItem(persona.id, task2.id, 'move_earlier');
      expect(moved.moved).toBe(true);

      const pageWhileBusy = await personasService.page(persona.id, 'ended=10');
      expect(pageWhileBusy.presentation.current).not.toBeNull();
      expect(pageWhileBusy.presentation.tasks.find(t => t.id === dependentTask.id)?.state).toBe('blocked');

      // Theo asks the person a question -> shows up in Needs you, survives restart, person answers -> Theo finishes!
      await flujo.ai.goOn('theo-dock-ask', [
        {
          name: 'question',
          args: { questions: [{ prompt: 'Which carrier takes dock 3?', options: ['DHL', 'FedEx'] }] },
        },
      ]);
      let questionMatterId = '';
      await waitUntil(async () => {
        const m = (await flujo.api().needsYou()).matters.find(
          x => x.kind === 'question' && x.chat === askChatId,
        );
        if (m) questionMatterId = m.id;
        return Boolean(questionMatterId);
      }, { waitingFor: 'Theo question in Needs you' });

      await restartFlujo();
      const stillAsking = (await flujo.api().needsYou()).matters.find(x => x.id === questionMatterId);
      expect(stillAsking).toBeDefined();

      // After restart, askChatId is parked waiting for the person, so Theo immediately starts reordered Task Beta (ahead of Task Alpha)!
      await waitUntil(() => flujo.ai.isThinkingAbout('theo-task-beta'), {
        waitingFor: 'reordered Task Beta to run before Task Alpha while askChatId waits for person',
      });
      expect(flujo.ai.isThinkingAbout('theo-task-alpha')).toBe(false);

      // While Theo is busy on Task Beta, the person answers Theo's question from Needs you -> saved at once without blocking!
      await flujo.api().answerMatter(questionMatterId, { action: 'answer', answers: [['DHL']] });

      // Finish Task Beta with verified outcome, then let Theo resume askChatId with 'DHL' and finish Task Alpha
      await flujo.ai.goOn('theo-task-beta', [
        {
          name: 'report_activity_outcome',
          args: { resolution: 'succeeded', summary: 'Counted 42 pallet wrap rolls.' },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('Counted 42 pallet wrap rolls.'), {
        waitingFor: 'Task Beta outcome tool result',
      });
      await flujo.ai.goOn('Counted 42 pallet wrap rolls.', '42 pallet wrap rolls in stock.');
      flujo.ai.finishAll();
      await personasAtRest();

      expect(flujo.ai.told.some(t => t.includes('DHL'))).toBe(true);
      expect((await personasService.getWorkItem(persona.id, task2.id)).status).toBe('completed');
      // Complete Task Alpha so dependent Task Gamma unblocks!
      await personasService.updateWorkItem(persona.id, task1.id, { status: 'completed' });
      const pageAfterAlpha = await personasService.page(persona.id, 'ended=10');
      expect(pageAfterAlpha.presentation.tasks.find(t => t.id === dependentTask.id)?.state).toBe('ready');

      // 2) Pause, stop, retry, mark done + undo, and delete + restore a task from Trash!
      await personasService.controlWorkItem(persona.id, dependentTask.id, 'pause');
      expect((await personasService.getWorkItem(persona.id, dependentTask.id)).status).toBe('blocked');
      await personasService.controlWorkItem(persona.id, dependentTask.id, 'stop');
      expect((await personasService.getWorkItem(persona.id, dependentTask.id)).status).toBe('cancelled');

      // Delete task -> disappears -> restore from Trash -> comes back!
      const trashedTask = await personasService.deleteWorkItem(persona.id, dependentTask.id);
      expect((await personasService.listWorkItems(persona.id)).some(w => w.id === dependentTask.id)).toBe(false);
      await trashService.restore(trashedTask.id);
      expect((await personasService.listWorkItems(persona.id)).some(w => w.id === dependentTask.id)).toBe(true);

      // 3) Simulate computer off for a week when `tomorrowTask` was due (clock advances forward by 7 days!)
      const realDateNow = Date.now;
      const sevenDaysLater = baseNow + 7 * 24 * 60 * 60 * 1_000;
      const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => sevenDaysLater);
      try {
        const pageAfterWeekOff = await personasService.page(persona.id, 'ended=10');
        const overdueSummary = pageAfterWeekOff.presentation.tasks.find(t => t.id === tomorrowTask.id);
        expect(overdueSummary?.state).toBe('overdue');
      } finally {
        dateSpy.mockRestore();
        Date.now = realDateNow;
      }

      // 4) Ongoing goal: starts Round 1 automatically, pauses & resumes, crosses a day change, and achieves goal!
      const goalItem = await personasService.createWorkItem(persona.id, {
        title: 'Keep carrier SLA green theo-goal-sla',
        priority: 'normal',
        dependencyIds: [],
        goal: {
          successCriteria: 'Verify carrier on-time rate reaches 99 percent.',
          completionPolicy: 'success_criteria',
          continuationIntervalMs: 60_000,
          maxRoundsPerDay: 2,
        },
      });
      await personasAtRest();

      // Pause & resume the ongoing goal
      await personasService.controlWorkItem(persona.id, goalItem.id, 'pause');
      expect((await personasService.getWorkItem(persona.id, goalItem.id)).goal?.state).toBe('paused');

      // Advance runtimeClock by 25 hours (day changes!) and resume/retry goal to completion with `goal_achieved: true`
      const clockMod = flujo.part<typeof import('@/backend/services/enduringAgents/runtimeClock')>(
        'backend/services/enduringAgents/runtimeClock',
      );
      const fsClock = clockMod.getPersonaFilesystemClock();
      const nextDayOffset = 25 * 60 * 60 * 1_000;
      clockMod._setPersonaRuntimeClockForTests({
        now: () => fsClock.now() + nextDayOffset,
        monotonicNow: () => fsClock.monotonicNow() + nextDayOffset,
        setTimer: (fn, ms) => fsClock.setTimer(fn, ms),
        sleep: (ms) => fsClock.sleep(ms),
      });
      try {
        flujo.ai.thinks = true;
        await personasService.controlWorkItem(persona.id, goalItem.id, 'retry');
        // Theo looks through earlier rounds first. What he reads there quotes the goal, but writes the end of its line differently.
        const upkeep = 'With this the chat is read to its end';
        const goalRound = 'theo-goal-sla\\n';
        await waitUntil(async () => {
          if (flujo.ai.isThinkingAbout(upkeep)) await flujo.ai.goOn(upkeep, 'No new notes.');
          return flujo.ai.isThinkingAbout(goalRound);
        }, { waitingFor: 'Theo ongoing goal round after day change' });
        await flujo.ai.goOn(goalRound, [
          {
            name: 'report_activity_outcome',
            args: {
              resolution: 'succeeded',
              summary: 'Carrier on-time rate verified at 99.4 percent.',
              goal_achieved: true,
            },
          },
        ]);
        await waitUntil(() => flujo.ai.isThinkingAbout('99.4 percent'), {
          waitingFor: 'Theo goal_achieved outcome result',
        });
        await flujo.ai.goOn('99.4 percent', 'Carrier SLA goal achieved at 99.4 percent.');
        flujo.ai.finishAll();
        await personasAtRest();
        await waitUntil(async () => (await personasService.getWorkItem(persona.id, goalItem.id)).status === 'completed', {
          waitingFor: 'the goal to be finished',
        });
      } finally {
        clockMod._setPersonaRuntimeClockForTests(undefined);
      }

      expect((await personasService.getWorkItem(persona.id, goalItem.id)).goal?.state).toBe('completed');

      // 5) Inspect History and HistoryDetails across restart
      await restartFlujo();
      const history = await personasService.history(persona.id, 'chats=10&entries=20');
      expect(history.total).toBeGreaterThan(0);
      expect(history.entries.length).toBeGreaterThan(0);
      const betaEntry = history.entries.find(e => e.resultSummary?.includes('42 pallet wrap rolls')) ?? history.entries[0]!;
      const details = await personasService.historyDetails(persona.id, betaEntry.key);
      expect(details.instructions).toContain('Theo');
    },
  },
  {
    what: 'applies live edits while working, merges two-window changes with version restore, survives AI failure/deletion and disabled apps, queues work while turned off, duplicates without memory, deletes and restores with automations, and upgrades older-version records',
    state: 'working agent with memory edited from two windows while AIs and apps fail, turned off/on, duplicated, deleted and restored, plus legacy records across restarts',
    run: async () => {
      const createdAutomations: string[] = [];
      try {
        const altAi = await connectSecondAi(nextId('omar-alt-ai'));
        const appOne = nextId('omar-app-1');
        const appTwo = nextId('omar-app-2');
        await connectApp(appOne, 'omar-app1-ok');
        await connectApp(appTwo, 'omar-app2-ok');

        const role = await rolesService.create({
          name: nextId('Incident Commander'),
          prompt: 'INITIAL_ROLE_PROMPT: Coordinate incident response.',
        });
        const { persona } = await personasService.create({
          name: 'Omar',
          mission: 'Keep production services healthy.',
          roleVersionId: role.currentVersionId,
          idempotencyKey: nextId('omar-live-key'),
          initialMemories: [{ content: 'Primary pager rotation is #oncall-core.' }],
        });

        // 1) Start an in-flight turn, and WHILE Omar is mid-work, change his AI, apps, instructions, mission, and name!
        const chatId = nextId('omar-live-chat');
        const omarSetup = { answerer: { kind: 'memory' as const, id: persona.id, name: 'Omar' }, apps: [], level: 'never' as const };
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'omar-1',
          text: 'Handle database alert omar-inflight-1',
          when: 'after',
          setup: omarSetup,
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('omar-inflight-1'), { waitingFor: 'Omar in-flight turn 1' });

        // Live changes while working!
        const grant1 = await personasService.grantApp(persona.id, { mcpServerName: appOne });
        await personasService.changeApp(persona.id, grant1.id, {
          mcpServerName: appOne,
          enabledTools: ['echo'],
          before: { enabledTools: undefined, toolParameterPresets: undefined },
        });
        const grant2 = await personasService.grantApp(persona.id, { mcpServerName: appTwo });
        await personasService.revokeApp(persona.id, grant2.id);

        const compMidRun = await personasService.getComposition(persona.id);
        const coreFlowId = compMidRun.core!.effectiveFlowRef;
        const coreFlow = (await flowService.readFlow(coreFlowId))!;
        const nextCore = structuredClone(coreFlow);
        const proc = nextCore.nodes.find(n => n.type === 'process')!;
        proc.data.properties = {
          ...(proc.data.properties ?? {}),
          promptTemplate: 'UPDATED_CORE_INSTRUCTIONS_V2: Always check #oncall-core first.',
        };
        await flowService.saveChanges(coreFlow, nextCore);

        const models = [PLAYED_MODEL, altAi];
        await changeAiOfAgent(persona.id, PLAYED_MODEL.id, altAi, models);

        // Two windows editing Omar concurrently from the same expectedUpdatedAt baseline!
        const baseline = (await personasService.page(persona.id, 'ended=5')).persona;
        await Promise.all([
          personasService.update(persona.id, {
            name: 'Tariq',
            expectedUpdatedAt: baseline.updatedAt,
          }),
          personasService.update(persona.id, {
            mission: 'UPDATED_MISSION_TWO_WINDOWS: Lead global SRE incidents.',
            expectedUpdatedAt: baseline.updatedAt,
          }),
        ]);
        const merged = (await personasService.page(persona.id, 'ended=5')).persona;
        expect(merged.name).toBe('Tariq');
        expect(merged.mission).toBe('UPDATED_MISSION_TWO_WINDOWS: Lead global SRE incidents.');

        // Finish in-flight turn 1 cleanly
        await flujo.ai.goOn('omar-inflight-1', 'In-flight incident triaged.');
        flujo.ai.finishAll();
        await personasAtRest();
        await waitForAssistant(chatId, 'In-flight incident triaged.');

        // Next turn uses the new name, merged mission, updated Core instructions, new AI, and granted appOne!
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'omar-2',
          text: 'Second incident check omar-turn-2',
          when: 'after',
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('omar-turn-2'), { waitingFor: 'Omar turn 2 with new setup' });
        const turn2Prompt = flujo.ai.told.find(t => t.includes('omar-turn-2'))!;
        expect(turn2Prompt).toContain('Tariq');
        expect(turn2Prompt).toContain('UPDATED_MISSION_TWO_WINDOWS');
        expect(turn2Prompt).toContain('UPDATED_CORE_INSTRUCTIONS_V2');
        await flujo.ai.goOn('omar-turn-2', [{ name: encodedTool(appOne, 'echo'), args: {} }]);
        await waitUntil(() => flujo.ai.isThinkingAbout('omar-app1-ok'), { waitingFor: 'Omar granted appOne result' });
        await flujo.ai.goOn('omar-app1-ok', 'Second incident resolved with appOne.');
        flujo.ai.finishAll();
        await personasAtRest();
        await waitForAssistant(chatId, 'Second incident resolved with appOne.');

        // Versions & restoreVersion: inspect Omar's versions and restore an earlier version!
        const versionPage = await personasService.versions(persona.id);
        expect(versionPage.versions.length).toBeGreaterThan(0);
        const nameVersion = versionPage.versions.find(v => v.fields.some(f => f.field === 'name'));
        expect(nameVersion).toBeDefined();
        await personasService.restoreVersion(persona.id, nameVersion!.id);
        expect((await personasService.page(persona.id, 'ended=5')).persona.name).toBe('Omar');

        // 2) Failure resilience: AI fails once, bound AI is deleted (stand-in takes over), and granted app is disabled!
        flujo.ai.refusesWith = '503 upstream provider overloaded';
        await flujo.api().sendMessage(chatId, {
          clientId: 'omar-fail-once',
          text: 'Check retry after transient AI failure omar-transient-q',
          when: 'after',
        });
        await personasAtRest();

        // Delete altAi (which Omar's Core flow was switched to!) and disable appOne -> stand-in AI answers and appIssues reports appOne!
        const delModelRes = await fetch(`/api/model/${encodeURIComponent(altAi.id)}`, { method: 'DELETE' });
        expect([200, 204]).toContain(delModelRes.status);
        await flujo.withApps(apps =>
          apps.updateServerConfig(appOne, {
            name: appOne,
            transport: 'stdio',
            command: process.execPath,
            args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
            disabled: true,
          } as never),
        );
        const compWithIssues = await personasService.getComposition(persona.id);
        expect(compWithIssues.appIssues?.length).toBeGreaterThan(0);

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'omar-standin',
          text: 'Answer with stand-in AI and disabled app omar-standin-q',
          when: 'after',
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('omar-standin-q'), {
          waitingFor: 'Omar answering via stand-in AI while appOne is disabled',
        });
        await flujo.ai.goOn('omar-standin-q', 'Answered on stand-in AI without appOne.');
        flujo.ai.finishAll();
        await personasAtRest();
        await waitForAssistant(chatId, 'Answered on stand-in AI without appOne.');

        // 3) Turn Omar off (`disabled`) while a message arrives, then turn back on (`idle`) -> queued message runs!
        await personasService.update(persona.id, { lifecycleState: 'disabled' });
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'omar-while-off',
          text: 'Queued while Omar is turned off omar-off-msg',
          when: 'after',
        });
        expect(flujo.ai.isThinkingAbout('omar-off-msg')).toBe(false);
        await personasService.update(persona.id, { lifecycleState: 'idle' });
        await waitUntil(() => flujo.ai.isThinkingAbout('omar-off-msg'), {
          waitingFor: 'queued message to run once Omar is turned back on',
        });
        await flujo.ai.goOn('omar-off-msg', 'Back online and caught up.');
        flujo.ai.finishAll();
        await personasAtRest();
        await waitForAssistant(chatId, 'Back online and caught up.');

        // 4) Duplicate Omar -> twin keeps setup/apps without any of Omar's memories; permanently deleting twin marks its chat personaArchived so Duplicate is omitted!
        const twin = await personasService.duplicate(persona.id, 'Omar Twin');
        const twinNotes = await personasService.notes(twin.id, 'important=20&remembered=20');
        expect(twinNotes.total).toBe(0);
        const twinComp = await personasService.getComposition(twin.id);
        expect(twinComp.appRefs).toContain(appOne);
        const fleetingTwin = await personasService.duplicate(persona.id, 'Omar Fleeting');
        const twinChatId = nextId('twin-archive-chat');
        await flujo.api().sendMessage(twinChatId, {
          clientId: 'twin-1',
          text: 'Hello twin',
          when: 'after',
          setup: { answerer: { kind: 'memory', id: fleetingTwin.id, name: 'Omar Fleeting' }, apps: [], level: 'never' },
        });
        await personasAtRest();
        const personaDeletePart = flujo.part<typeof import('@/backend/services/enduringAgents/personaDeletion')>(
          'backend/services/enduringAgents/personaDeletion',
        );
        const deletionPreview = await personaDeletePart.previewPersonaDeletion(fleetingTwin.id);
        await personaDeletePart.deletePersona(fleetingTwin.id, {
          previewToken: deletionPreview.previewToken,
          archivePolicy: 'anonymize',
          confirmation: 'DELETE',
        });
        const archivedTwinRow = (await flujo.api().list({})).rows.find(r => r.id === twinChatId)!;
        expect(archivedTwinRow.withMemory).toBe(true);
        expect(actionsFor([archivedTwinRow]).has('duplicate')).toBe(false);

        // 5) Delete Omar while a scheduled automation references him, restart FLUJO, then restore Omar!
        await ensureSchedulerStarted();
        const omarAutoRes = await plannedExecutionsService.create({
          ...inputOf(
            {
              ...draftOf(),
              ...doneBy({ kind: 'memory', id: persona.id, name: 'Omar' }, draftOf()),
              flowId: coreFlowId,
              trigger: dailyAtQuietHour,
              prompt: 'Daily SRE check omar-restored-auto',
            },
            'Omar Daily SRE',
          ),
          saveConversations: true,
        });
        expect(omarAutoRes.success).toBe(true);
        const omarAuto = omarAutoRes.execution!;
        createdAutomations.push(omarAuto.id);

        const delId = nextId('del-omar');
        const deleted = await deleteWithUndo(delId, [{ kind: 'agent-with-memory', id: persona.id, name: 'Omar' }]);
        expect(deleted.isDone).toBe(true);
        expect((await personasService.list()).some(p => p.id === persona.id)).toBe(false);

        await restartFlujo();
        expect((await personasService.list()).some(p => p.id === persona.id)).toBe(false);

        const restored = await undoDeletion(delId);
        expect(restored.undo?.isDone).toBe(true);
        expect((await personasService.list()).some(p => p.id === persona.id)).toBe(true);
        const notesAfterRestore = await personasService.notes(persona.id, 'important=20&remembered=20');
        expect(
          [...notesAfterRestore.groups.important.notes, ...notesAfterRestore.groups.remembered.notes].some(n =>
            n.note.content.includes('#oncall-core'),
          ),
        ).toBe(true);

        // Restored Omar runs his scheduled automation cleanly!
        flujo.ai.thinks = true;
        void plannedExecutionsService.runNow(omarAuto.id);
        await waitUntil(() => flujo.ai.isThinkingAbout('omar-restored-auto'), {
          waitingFor: 'restored Omar scheduled automation to run',
        });
        await flujo.ai.goOn('omar-restored-auto', 'Daily SRE check green after restore.');
        flujo.ai.finishAll();
        await personasAtRest();

        // 6) Older-version Persona record (coreFlowRef without coreBinding/behaviors + legacy PlannedExecution without personaId)
        const storePart = flujo.part<typeof import('@/backend/services/enduringAgents/store')>(
          'backend/services/enduringAgents/store',
        );
        const storagePart = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        const { StorageKey } = flujo.part<typeof import('@/shared/types/storage')>('shared/types/storage');
        const twinRaw = (await storePart.getPersona(twin.id))!;
        const twinCoreRef = twinRaw.composition!.coreFlowRef!;
        await storePart.updatePersona({
          ...twinRaw,
          composition: {
            coreFlowRef: twinCoreRef,
          },
          updatedAt: twinRaw.updatedAt + 1,
        });
        const legacyAutoId = nextId('legacy-auto');
        createdAutomations.push(legacyAutoId);
        const currentStore = (await storagePart.loadItem<{
          version: number;
          paused: boolean;
          executions: Array<Record<string, unknown>>;
        }>(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: [] }));
        await storagePart.saveItem(StorageKey.PLANNED_EXECUTIONS, {
          ...currentStore,
          executions: [
            ...currentStore.executions,
            {
              id: legacyAutoId,
              name: 'Legacy Twin Schedule',
              enabled: false,
              flowId: twinCoreRef,
              prompt: 'Legacy twin check',
              trigger: dailyAtQuietHour,
              saveConversations: true,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        });

        await restartFlujo();
        const upgradedAuto = await scheduler().get(legacyAutoId);
        expect(upgradedAuto?.personaId).toBe(twin.id);
        const upgradedComp = await personasService.getComposition(twin.id);
        expect(upgradedComp.core?.effectiveFlowRef).toBe(twinCoreRef);
        expect(upgradedComp.behaviors.length).toBeGreaterThanOrEqual(2);
      } finally {
        await cleanupAutomations(createdAutomations);
      }
    },
  },
];

describe('everyday work with agents with memory', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
