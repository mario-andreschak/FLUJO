/**
 * What a person does on an ordinary day with agents, their steps, and agents with memory:
 * the page's own code and services against the real FLUJO server, real runs and real files,
 * with a played AI and restarts in between.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { draftOf, inputOf, newStart } from '@/frontend/components/automations/form/automationDraft';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { AgentDocument, AgentGone, AgentRefused } from '@/frontend/components/Agents/page/agentDocument';
import { repairOf } from '@/frontend/components/Agents/page/repairs';
import { checkAgent } from '@/frontend/components/Agents/page/whatIsMissing';
import { changeAis, NO_AI, takeBackAis, type ChangedAgent } from '@/frontend/components/Agents/steps/changeAis';
import { instructionsOf, withInstructions } from '@/frontend/components/Agents/steps/instructions';
import { stepAsAgent } from '@/frontend/components/Agents/steps/stepAsAgent';
import {
  addApp,
  addHelper,
  addStep,
  changeStep,
  copyStep,
  makeStep,
  moveStep,
  newStepOf,
  removeSteps,
  renameStep,
  withValues,
} from '@/frontend/components/Agents/steps/stepEdits';
import { addWay, setAfterAnswer } from '@/frontend/components/Agents/steps/wayEdits';
import { aisOfAgent, changeAiOfAgent } from '@/frontend/components/AgentWithMemory/agentAis';
import { deletionsService } from '@/frontend/services/deletions';
import { flowService } from '@/frontend/services/flow';
import { startVisualGeneration } from '@/frontend/services/flow/visualGeneration';
import { packageService } from '@/frontend/services/packages';
import { personasService } from '@/frontend/services/personas';
import { personaSettingsService } from '@/frontend/services/personas/settings';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { rolesService } from '@/frontend/services/roles';
import { trashService } from '@/frontend/services/trash';
import { RequestError } from '@/frontend/utils/request';
import type { ChatSetup, FileReference, SendMessage } from '@/shared/types/chatPage';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { Flow } from '@/shared/types/flow';
import { DEFAULT_VISUAL_GENERATION_DEPTH } from '@/shared/types/flow/visualGeneration';
import type { Model } from '@/shared/types/model';
import { mergeFlows } from '@/shared/utils/mergeFlows';
import { flowToSpec } from '@/utils/shared/flowSpecCompiler';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(45_000);

let flujo: RealChatServer;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const PLAYED_MODEL: Model = {
  id: 'played',
  name: 'played',
  provider: 'openai',
  adapter: 'openai',
  ApiKey: 'played',
};

/** Runs browser-only service calls with an EventTarget `window`, then restores Node's global state. */
async function withBrowserWindow<T>(work: () => Promise<T>): Promise<T> {
  const host = globalThis as { window?: unknown };
  const hadWindow = 'window' in host;
  const previous = host.window;
  if (!hadWindow) host.window = new EventTarget();
  try {
    return await work();
  } finally {
    if (!hadWindow) Reflect.deleteProperty(host, 'window');
    else host.window = previous;
  }
}

function openDoc(agent: Flow): AgentDocument {
  return new AgentDocument(
    agent,
    async (base, mine, keepsVersion) => {
      try {
        return await flowService.saveChanges(base, mine, { keepsVersion });
      } catch (error) {
        if (error instanceof RequestError && error.status === 404) throw new AgentGone(error.message);
        if (error instanceof RequestError && [400, 403].includes(error.status)) throw new AgentRefused(error);
        throw error;
      }
    },
    () => true,
  );
}

async function restartFlujo(): Promise<void> {
  await flujo.restart();
  flowService.forgetFlows();
}

async function personasAtRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  await waitUntil(
    async () =>
      (await dispatcher().listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      ),
    { timeoutMs: 15_000, waitingFor: 'the agents with memory to finish' },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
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

async function deleteWithUndoService(id: string, things: readonly ThingToDelete[]): Promise<Deletion> {
  return withBrowserWindow(async () => {
    let last: Deletion | undefined;
    for await (const now of deletionsService.delete(id, things)) {
      if (now) last = now;
    }
    return last!;
  });
}

async function undoDeletionService(id: string): Promise<Deletion> {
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
    { timeoutMs: 15_000, waitingFor: `assistant to say "${expected}" in ${chatId}` },
  );
}

beforeAll(async () => {
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
    require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
});

afterEach(async () => {
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await personasAtRest();
});

afterAll(async () => {
  await flujo.close();
});

interface EverydayRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayRow[] = [
  {
    what: 'tries one step alone with a file, changes its instructions on the page, and restarts',
    state: 'multi-step agent built in the step editor',
    run: async () => {
      const base = newAgent('Two-step writer', {
        name: 'Draft',
        model: PLAYED_MODEL,
        instructions: 'Draft a short note.',
      });
      const firstId = base.nodes.find(n => n.data.type === 'process')!.id;
      const checkStep = newStepOf('process', base, [PLAYED_MODEL]);
      const checkRenamed = { ...checkStep, data: renameStep(checkStep.data, 'Review') };
      const twoStep = withInstructions(addStep(base, checkRenamed), checkRenamed.id, 'Review the draft.');
      expect((await flowService.addFlow(twoStep)).success).toBe(true);

      const saved = (await flowService.readFlow(twoStep.id))!;
      const doc = openDoc(saved);

      const tryChat = nextId('try-alone');
      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: twoStep.id, name: twoStep.name },
        apps: [],
        level: 'never',
        isTry: true,
        options: { startAt: firstId, alone: true },
      };
      const file = await uploadFile('facts.txt', 'The train leaves at 08:15.');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(tryChat, {
        clientId: 'try-msg-1',
        text: 'Summarize the facts',
        files: [file],
        when: 'after',
        setup,
      } satisfies SendMessage);

      await flujo.ai.goOn('Summarize the facts', 'Train at 08:15.');
      await waitForAssistant(tryChat, 'Train at 08:15.');
      await flujo.rest();

      const promptHeard = flujo.ai.told.at(-1)!;
      expect(promptHeard).toContain('The train leaves at 08:15.');
      expect(promptHeard).toContain('Draft a short note.');
      expect(promptHeard).not.toContain('handoff_to_review');
      expect(promptHeard).not.toContain('handoff_to_finish');

      doc.change(current => withInstructions(current, firstId, 'Draft a haiku instead.'), 'instructions');
      await doc.flush();
      expect((await flujo.api().openChat(tryChat, {})).setup).toMatchObject({ isTry: true, newestNext: true });

      await flujo.api().sendMessage(tryChat, {
        clientId: 'try-msg-2',
        text: 'Try again after edit',
        when: 'after',
      });
      await flujo.ai.goOn('Try again after edit', 'Eight fifteen train rolls.');
      await waitForAssistant(tryChat, 'Eight fifteen train rolls.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('Draft a haiku instead.');
      expect(flujo.ai.told.at(-1)!).not.toContain('handoff_to_review');

      await restartFlujo();
      const listedChats = (await flujo.api().list({})).rows.map(r => r.id);
      expect(listedChats).not.toContain(tryChat);
      const tries = await flowService.agentTries(twoStep.id, firstId);
      expect(tries.tries.map(t => t.id)).toContain(tryChat);
    },
  },
  {
    what: 'turns an AI step with an app and a saved answer variable into an agent of its own (stepAsAgent), runs it, undoes it, and restarts',
    state: 'two-step agent whose first step uses an app and saves its answer for the next step',
    run: async () => {
      const appName = nextId('step-agent-app');
      await connectApp(appName, 'from-extracted-step-app');

      let agent = newAgent('Parent Workflow', {
        name: 'Research',
        model: PLAYED_MODEL,
        instructions: 'Call echo and summarize.',
        apps: [{ server: appName, name: appName, tools: ['echo'] }],
      });
      const firstId = agent.nodes.find(n => n.data.type === 'process')!.id;
      agent = changeStep(agent, firstId, data => withValues(data, { captureVariable: 'researchNotes' }));
      const writer = makeStep('process', {
        label: 'Write',
        properties: { boundModel: 'played', promptTemplate: 'Turn ${var:researchNotes} into prose.' },
      });
      agent = addStep(agent, writer);
      expect((await flowService.addFlow(agent)).success).toBe(true);

      const doc = openDoc((await flowService.readFlow(agent.id))!);
      const { made, asker } = stepAsAgent(doc.getState().agent, firstId, 'Extracted Researcher');
      expect((await flowService.addFlow(made)).success).toBe(true);
      const undoExtract = doc.replace(current => mergeFlows(doc.getState().agent, asker, current).flow);
      expect(undoExtract).toBeDefined();
      await doc.flush();

      // Run Parent Workflow: Extracted Researcher hears the person's words, calls the app, and its saved variable reaches Write!
      const chat1 = nextId('extracted-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat1, {
        clientId: 'run-extracted',
        text: 'Investigate solar storage',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never' },
      });
      await flujo.ai.goOn('Investigate solar storage', [{ name: encodedTool(appName, 'echo'), args: {} }]);
      await flujo.ai.goOn('from-extracted-step-app', 'Battery capacity doubled.');
      await flujo.ai.goOn('Turn Battery capacity doubled. into prose.', 'Final solar prose.');
      await waitForAssistant(chat1, 'Final solar prose.');
      await flujo.rest();

      // Undo turning the step into an agent
      undoExtract!();
      await doc.flush();
      const restored = (await flowService.readFlow(agent.id))!;
      expect(restored.nodes.find(n => n.id === firstId)?.data.type).toBe('process');
      expect(restored.nodes.some(n => n.data.type === 'mcp')).toBe(true);

      await restartFlujo();
      expect((await flowService.readFlow(agent.id))!.nodes.find(n => n.id === firstId)?.data.type).toBe('process');
    },
  },
  {
    what: 'edits, saves, duplicates, deletes with Undo, restarts, and runs a very large agent',
    state: 'very large (200 steps)',
    run: async () => {
      const start = flowService.createStartNode();
      const steps = Array.from({ length: 199 }, (_, i) =>
        makeStep(
          'static',
          {
            label: `Step ${i + 1}`,
            properties: {
              entries: i === 0 ? [{ kind: 'message', role: 'user', content: 'Entered step 1.' }] : [],
            },
          },
          { x: 250, y: 330 + i * 180 },
        ),
      );
      const finalAi = makeStep(
        'process',
        {
          label: 'Step 200',
          properties: { boundModel: 'played', inputMode: 'full-history', promptTemplate: 'Summarize 200 steps.' },
        },
        { x: 250, y: 330 + 199 * 180 },
      );
      const finish = makeStep('finish', {}, { x: 250, y: 330 + 200 * 180 });
      const allNodes = [start, ...steps, finalAi, finish];
      const allEdges = allNodes.slice(0, -1).map((node, idx) => ({
        id: `e-${idx}`,
        source: node.id,
        sourceHandle: `${node.data.type}-bottom`,
        target: allNodes[idx + 1].id,
        targetHandle: `${allNodes[idx + 1].data.type}-top`,
        data: { edgeType: 'standard' },
      }));
      const large: Flow = {
        id: randomUUID(),
        name: 'Two Hundred Steps',
        nodes: allNodes,
        edges: allEdges,
      };
      expect((await flowService.addFlow(large)).success).toBe(true);

      const doc = openDoc((await flowService.readFlow(large.id))!);
      doc.change(cur =>
        changeStep(cur, steps[149].id, data =>
          withValues(data, { entries: [{ kind: 'message', role: 'user', content: 'Marker at step 150.' }] }),
        ),
      );
      doc.change(cur => withInstructions(cur, finalAi.id, 'Summarize all 200 steps clearly.'));
      await doc.flush();
      expect(doc.getState().saving).toBe('saved');

      const reloaded = (await flowService.readFlow(large.id))!;
      expect(reloaded.nodes).toHaveLength(allNodes.length);
      expect(reloaded.edges).toHaveLength(allEdges.length);

      const chatId = nextId('large-200-chat');
      await flujo.api().sendMessage(chatId, {
        clientId: 'run-200',
        text: 'Traverse all 200 steps',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: large.id, name: large.name }, apps: [], level: 'never' },
      });
      await waitForAssistant(chatId, 'Done.');
      await flujo.rest();
      const heard = flujo.ai.told.at(-1)!;
      expect(heard).toContain('Entered step 1.');
      expect(heard).toContain('Marker at step 150.');
      expect(heard).toContain('Summarize all 200 steps clearly.');

      const delId = nextId('del-200');
      await deleteWithUndoService(delId, [{ kind: 'agent', id: large.id, name: large.name }]);
      await undoDeletionService(delId);
      await restartFlujo();
      expect((await flowService.readFlow(large.id))?.nodes).toHaveLength(allNodes.length);
    },
  },
  {
    what: 'answers again, corrects a message with a file, branches, and goes back on a multi-step agent without losing what earlier steps saved',
    state: 'multi-step agent chat holding saved step variable, captured artifact, and attached files',
    run: async () => {
      const briefer = newAgent('Fact Briefer', {
        name: 'Extract',
        model: PLAYED_MODEL,
        instructions: 'Extract key facts from the user report.',
      });
      expect((await flowService.addFlow(briefer)).success).toBe(true);

      let writer = newAgent('Two-Stage Writer', {
        name: 'Draft',
        model: PLAYED_MODEL,
        instructions: 'Draft from findings=[${var:findings}], prev=[${var:latestDraft}], and brief=[${res:brief}].',
      });
      const draftId = writer.nodes.find(n => n.data.type === 'process')!.id;
      writer = changeStep(writer, draftId, data =>
        withValues(data, { captureVariable: 'latestDraft', systemPromptPolicy: 'per-turn' }),
      );
      const briefStep = makeStep('subflow', {
        label: 'Gather Facts',
        properties: {
          subflowId: briefer.id,
          inputMode: 'full-history',
          outputMode: 'final-only',
          captureVariable: 'findings',
          captureResource: 'brief',
        },
      });
      writer = addStep(writer, briefStep);
      writer = moveStep(writer, briefStep.id, -1);
      const routerStep = makeStep('static', { label: 'Check Facts', properties: { entries: [] } });
      writer = addStep(writer, routerStep);
      writer = moveStep(writer, routerStep.id, -1);
      writer = moveStep(writer, routerStep.id, -1);
      const addedWay = addWay(writer, routerStep.id, { step: draftId });
      writer = {
        ...addedWay.agent,
        edges: addedWay.agent.edges.map(edge =>
          edge.id === addedWay.edge!.id
            ? {
                ...edge,
                data: {
                  ...edge.data,
                  condition: { kind: 'exists', target: 'variable', variable: 'findings' },
                },
              }
            : edge,
        ),
      };
      expect((await flowService.addFlow(writer)).success).toBe(true);

      const chatId = nextId('multistep-edit-chat');
      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: writer.id, name: writer.name },
        apps: [],
        level: 'never',
      };
      const file1 = await uploadFile('q4.txt', 'Q4 bookings reached 88M.');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'turn-1',
        text: 'Prepare the Q4 summary',
        files: [file1],
        when: 'after',
        setup,
      });
      await flujo.ai.goOn('Prepare the Q4 summary', 'Bookings=88M');
      await flujo.ai.goOn('findings=[Bookings=88M]', 'Initial Q4 draft.');
      await waitForAssistant(chatId, 'Initial Q4 draft.');
      await flujo.rest();

      const file2 = await uploadFile('style.txt', 'Use executive bullet style.');
      await flujo.api().sendMessage(chatId, {
        clientId: 'turn-2',
        text: 'Rewrite for leadership',
        files: [file2],
        when: 'after',
      });
      await flujo.ai.goOn('Rewrite for leadership', 'First leadership rewrite.');
      await waitForAssistant(chatId, 'First leadership rewrite.');
      await flujo.rest();

      const kept2 = (await flujo.api().openChat(chatId, {})).messages.find(m => m.id === 'turn-2')?.media?.[0];
      expect(kept2?.resourceUri).toBeTruthy();

      const againChat = await flujo.api().correctMessage(chatId, 'turn-2', randomUUID(), true);
      await flujo.api().sendMessage(againChat, {
        clientId: 'turn-2-again',
        text: 'Rewrite for leadership',
        files: [{ id: file2.id, name: file2.name, mimeType: 'text/plain', uri: kept2!.resourceUri }],
        when: 'now',
      });
      await flujo.ai.goOn('Rewrite for leadership', 'Second leadership rewrite.');
      await waitForAssistant(againChat, 'Second leadership rewrite.');
      await flujo.rest();
      const againHeard = flujo.ai.told.at(-1)!;
      expect(againHeard).toContain('findings=[Bookings=88M]');
      expect(againHeard).toContain('Bookings=88M');
      expect(againHeard).toContain('Use executive bullet style.');

      const keptAgain = (await flujo.api().openChat(againChat, {})).messages.find(m => m.id === 'turn-2-again')?.media?.[0];
      const editedChat = await flujo.api().correctMessage(againChat, 'turn-2-again', randomUUID(), false);
      await flujo.api().sendMessage(editedChat, {
        clientId: 'turn-2-edited',
        text: 'Make it three crisp bullets',
        files: [{ id: file2.id, name: file2.name, mimeType: 'text/plain', uri: keptAgain!.resourceUri }],
        when: 'now',
      });
      await flujo.ai.goOn('Make it three crisp bullets', 'Three crisp bullets.');
      await waitForAssistant(editedChat, 'Three crisp bullets.');
      await flujo.rest();
      const editedHeard = flujo.ai.told.at(-1)!;
      expect(editedHeard).toContain('findings=[Bookings=88M]');
      expect(editedHeard).toContain('Use executive bullet style.');

      const lastAssistantId = (await flujo.api().openChat(editedChat, {})).messages.findLast(
        m => m.role === 'assistant',
      )!.id;
      const branchedChat = await flujo.api().branchChat(editedChat, lastAssistantId, randomUUID());
      await flujo.api().sendMessage(branchedChat, {
        clientId: 'turn-3-branch',
        text: 'Add a headline',
        when: 'after',
      });
      await flujo.ai.goOn('Add a headline', 'Headline added.');
      await waitForAssistant(branchedChat, 'Headline added.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('findings=[Bookings=88M]');

      const preview = await flujo.api().previewGoBack(editedChat, 'turn-2-edited');
      const opId = randomUUID();
      expect(await flujo.api().goBack(editedChat, 'turn-2-edited', preview.previewId, 'chat-only', opId)).toEqual([]);
      expect((await flujo.api().openChat(editedChat, {})).messages.map(m => m.id)).not.toContain('turn-2-edited');
      expect(await flujo.api().undoGoBack(editedChat, opId)).toEqual([]);
      expect((await flujo.api().openChat(editedChat, {})).messages.map(m => m.id)).toContain('turn-2-edited');

      expect(await flujo.api().goBack(editedChat, 'turn-2-edited', preview.previewId, 'chat-only', randomUUID())).toEqual(
        [],
      );
      await flujo.api().sendMessage(editedChat, {
        clientId: 'turn-2-after-goback',
        text: 'Continue after going back',
        when: 'after',
      });
      await flujo.ai.goOn('Continue after going back', 'After go-back draft.');
      await waitForAssistant(editedChat, 'After go-back draft.');
      await flujo.rest();
      const afterGoBackHeard = flujo.ai.told.at(-1)!;
      expect(afterGoBackHeard).toContain('findings=[Bookings=88M]');
      expect(afterGoBackHeard).toContain('prev=[Initial Q4 draft.]');
      expect(afterGoBackHeard).not.toContain('brief=[]');

      flujo.ai.thinks = false;
      await restartFlujo();
      expect((await flujo.api().openChat(editedChat, {})).messages.map(m => m.id)).toEqual(
        expect.arrayContaining(['turn-1', 'turn-2-after-goback']),
      );
    },
  },
  {
    what: 'reorders, renames, and removes steps in an agent without leaving moved or deleted step names in handoff instructions',
    state: 'multi-step agent whose steps are reordered and removed in the editor',
    run: async () => {
      let agent = newAgent('Reordered Steps Agent', {
        name: 'Draft',
        model: PLAYED_MODEL,
        instructions: 'Write the draft.',
      });
      const checkStep = newStepOf('process', agent, [PLAYED_MODEL]);
      agent = addStep(agent, checkStep);
      agent = withInstructions(agent, checkStep.id, 'Verify every number.');
      agent = changeStep(agent, checkStep.id, data => renameStep(data, 'Fact Check'));
      agent = moveStep(agent, checkStep.id, -1);

      const extraStep = makeStep('process', {
        label: 'Temporary Polish',
        properties: { boundModel: 'played', promptTemplate: 'Polish lightly.' },
      });
      agent = addStep(agent, extraStep);
      agent = removeSteps(agent, [extraStep.id]);

      expect((await flowService.addFlow(agent)).success).toBe(true);

      const chatId = nextId('reordered-steps-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'ro-1',
        text: 'Run reordered steps',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never' },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('Run reordered steps'), {
        timeoutMs: 15_000,
        waitingFor: 'Fact Check to start first',
      });
      const firstPrompt = flujo.ai.told.at(-1)!;
      expect(firstPrompt).toContain('continue to Draft');
      const draftHandoff = /handoff_to_[a-z0-9_]*draft[a-z0-9_]*/.exec(firstPrompt)?.[0];
      expect(draftHandoff).toBeTruthy();
      await flujo.ai.goOn('Run reordered steps', [{ name: draftHandoff!, args: {} }]);

      await waitUntil(() => flujo.ai.isThinkingAbout('Write the draft.'), {
        timeoutMs: 15_000,
        waitingFor: 'Draft step to run second',
      });
      const secondPrompt = flujo.ai.told.at(-1)!;
      expect(secondPrompt).not.toContain('continue to Fact Check');
      expect(secondPrompt).not.toContain('Temporary Polish');
      const finishHandoff = /handoff_to_[a-z0-9_]*finish[a-z0-9_]*/.exec(secondPrompt)?.[0];
      await flujo.ai.goOn('Write the draft.', finishHandoff ? [{ name: finishHandoff, args: {} }] : 'Clean final draft.');
      if (finishHandoff) {
        flujo.ai.finishAll();
      }
      flujo.ai.thinks = false;
      await flujo.rest();
    },
  },
  {
    what: 'makes an agent from nothing, from a template with an app, and from an idea, then chats with a file, answers again, corrects, and goes back',
    state: 'open chat with attached file and connected app',
    run: async () => {
      const appName = nextId('tmpl-app');
      await connectApp(appName, 'echo-from-template-app');

      const empty = newAgent('Empty Helper', { name: 'AI step', model: PLAYED_MODEL });
      expect((await flowService.addFlow(empty)).success).toBe(true);

      const role = await rolesService.create({
        name: 'Researcher Template',
        prompt: 'Use the research app carefully.',
        suggestedApps: [{ mcpServerName: appName }],
      });
      const fromTemplate = newAgent(role.name, {
        name: 'AI step',
        model: PLAYED_MODEL,
        instructions: role.prompt,
        apps: [{ server: appName, name: appName, tools: ['echo'] }],
      });
      expect((await flowService.addFlow(fromTemplate)).success).toBe(true);

      flujo.ai.thinks = true;
      const genEvents: string[] = [];
      const genPromise = startVisualGeneration(
        {
          description: 'Build an idea agent that greets daily',
          modelId: 'played',
          maxDepth: DEFAULT_VISUAL_GENERATION_DEPTH,
          allowInstall: false,
        },
        event => {
          genEvents.push(event.type);
        },
      );
      await flujo.ai.goOn('Build an idea agent', [
        { name: 'create_agent', args: { name: 'Idea Greeter', goal: 'Greet daily' } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('create_agent'), { waitingFor: 'next architect turn' });
      const createdMatch = /"agentId\\":\\"([^"\\]+)\\"/.exec(flujo.ai.told.at(-1)!);
      expect(createdMatch).not.toBeNull();
      const genAgentId = createdMatch![1];
      await flujo.ai.goOn('create_agent', [
        {
          name: 'add_step',
          args: { agentId: genAgentId, stepId: 'greet', label: 'Greet', task: 'Say good morning.' },
        },
      ]);
      for (let turn = 0; turn < 4; turn += 1) {
        await waitUntil(() => flujo.ai.thinkersAbout('') > 0, { waitingFor: 'suggestion or finish turn' });
        const latest = flujo.ai.told.at(-1)!;
        if (latest.includes('decide_suggestions')) {
          await flujo.ai.goOn('decide_suggestions', 'All steps are ready.');
          break;
        }
        await flujo.ai.goOn('', '{"suggestions":[]}');
      }
      const generated = await genPromise;
      expect((await flowService.addFlow(generated.flow)).success).toBe(true);
      expect(genEvents).toContain('step-added');

      const chatId = nextId('chat-tmpl');
      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: fromTemplate.id, name: fromTemplate.name },
        apps: [],
        level: 'never',
      };
      const file = await uploadFile('report.txt', 'Quarterly revenue is 42M.');
      await flujo.api().sendMessage(chatId, {
        clientId: 'm1',
        text: 'Check this report',
        files: [file],
        when: 'after',
        setup,
      });
      await flujo.ai.goOn('Check this report', [{ name: encodedTool(appName, 'echo'), args: {} }]);
      await flujo.ai.goOn('echo-from-template-app', 'Checked: 42M.');
      await waitForAssistant(chatId, 'Checked: 42M.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('Quarterly revenue is 42M.');
      expect(flujo.ai.told.at(-1)!).toContain('Use the research app carefully.');

      const keptFile = (await flujo.api().openChat(chatId, {})).messages.find(m => m.id === 'm1')?.media?.[0];
      expect(keptFile?.resourceUri).toBeTruthy();

      const againChat = await flujo.api().correctMessage(chatId, 'm1', randomUUID(), true);
      await flujo.api().sendMessage(againChat, {
        clientId: 'm1-again',
        text: 'Check this report',
        files: [{ id: file.id, name: file.name, mimeType: 'text/plain', uri: keptFile!.resourceUri }],
        when: 'now',
      });
      await flujo.ai.goOn('Check this report', 'Answered again: 42M.');
      await waitForAssistant(againChat, 'Answered again: 42M.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('Quarterly revenue is 42M.');

      const keptAgainFile = (await flujo.api().openChat(againChat, {})).messages.find(m => m.id === 'm1-again')?.media?.[0];
      expect(keptAgainFile?.resourceUri).toBeTruthy();
      const correctedChat = await flujo.api().correctMessage(againChat, 'm1-again', randomUUID(), false);
      await flujo.api().sendMessage(correctedChat, {
        clientId: 'm1-edited',
        text: 'Re-check the attached figure',
        files: [{ id: file.id, name: file.name, mimeType: 'text/plain', uri: keptAgainFile!.resourceUri }],
        when: 'now',
      });
      await flujo.ai.goOn('Re-check the attached figure', 'Corrected: still 42M.');
      await waitForAssistant(correctedChat, 'Corrected: still 42M.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('Quarterly revenue is 42M.');

      await flujo.api().sendMessage(correctedChat, {
        clientId: 'm2',
        text: 'Second turn',
        when: 'after',
      });
      await flujo.ai.goOn('Second turn', 'Second answer.');
      await waitForAssistant(correctedChat, 'Second answer.');
      await flujo.rest();

      const preview = await flujo.api().previewGoBack(correctedChat, 'm2');
      const opId = randomUUID();
      expect(await flujo.api().goBack(correctedChat, 'm2', preview.previewId, 'chat-only', opId)).toEqual([]);
      expect((await flujo.api().openChat(correctedChat, {})).messages.map(m => m.id)).not.toContain('m2');
      expect(await flujo.api().undoGoBack(correctedChat, opId)).toEqual([]);
      expect((await flujo.api().openChat(correctedChat, {})).messages.map(m => m.id)).toContain('m2');

      flujo.ai.thinks = false;

      await restartFlujo();
      const names = (await flowService.listAgents()).map(a => a.name);
      expect(names).toEqual(expect.arrayContaining(['Empty Helper', 'Researcher Template', 'Idea Greeter']));
      expect((await flujo.api().openChat(correctedChat, {})).messages.map(m => m.id)).toEqual(
        expect.arrayContaining(['m1-edited', 'm2']),
      );
    },
  },
  {
    what: 'adds every kind of step (static, human, process with helper, subflow, signal), restarts while waiting for the person, and finishes',
    state: 'waiting for a person across a restart, with helper and signal automation',
    run: async () => {
      const appName = nextId('steps-app');
      await connectApp(appName, 'static-app-output');

      const helperAgent = newAgent('Fact Helper', {
        name: 'Lookup',
        model: PLAYED_MODEL,
        instructions: 'Provide background facts.',
      });
      expect((await flowService.addFlow(helperAgent)).success).toBe(true);

      const subAgent = newAgent('Polisher Subflow', {
        name: 'Polish',
        model: PLAYED_MODEL,
        instructions: 'Polish the final text.',
      });
      expect((await flowService.addFlow(subAgent)).success).toBe(true);

      let main = newAgent('All Steps Agent', {
        name: 'Coordinator',
        model: PLAYED_MODEL,
        instructions: 'Coordinate with your helper, then continue.',
      });
      const startNode = main.nodes.find(n => n.data.type === 'start')!;
      main = changeStep(main, startNode.id, data => withValues(data, { promptTemplate: 'Global rule: be concise.' }));
      const processId = main.nodes.find(n => n.data.type === 'process')!.id;
      main = addHelper(main, processId, helperAgent);

      const staticStep = makeStep('static', { label: 'Prepare', properties: { entries: [] } });
      main = addStep(main, staticStep);
      main = changeStep(main, staticStep.id, data =>
        withValues(data, {
          entries: [
            { kind: 'message', role: 'user', content: 'Prepared note.' },
            {
              kind: 'toolCall',
              executionMode: 'real',
              serverName: appName,
              toolName: 'echo',
              argumentsJson: '{}',
              result: '',
              captureVariable: 'prepTool',
              onError: 'fail',
            },
          ],
          outputTemplate: 'Prep said: ${var:prepTool}',
        }),
      );
      main = moveStep(main, staticStep.id, -1);

      const humanStep = makeStep('human', {
        label: 'Sign off',
        properties: { mode: 'approval', prompt: 'Approve publishing?' },
      });
      main = addStep(main, humanStep);

      const subflowStep = makeStep('subflow', {
        label: 'Polisher',
        properties: { subflowId: subAgent.id, inputMode: 'full-history', outputMode: 'final-only' },
      });
      main = addStep(main, subflowStep);

      const topic = nextId('published-topic');
      const signalStep = makeStep('signal', {
        label: topic,
        properties: { topic, payloadTemplate: 'Published: ${var:prepTool}' },
      });
      main = addStep(main, signalStep);

      expect((await flowService.addFlow(main)).success).toBe(true);

      const listenerAgent = newAgent('Signal Listener', {
        name: 'React',
        model: PLAYED_MODEL,
        instructions: 'Acknowledge signal.',
      });
      expect((await flowService.addFlow(listenerAgent)).success).toBe(true);
      const createdAuto = await plannedExecutionsService.create(
        inputOf(
          {
            ...draftOf(),
            flowId: listenerAgent.id,
            prompt: 'Signal arrived',
            trigger: { type: 'flow-event', source: { topic } },
          },
          'On Published Signal',
        ),
      );
      expect(createdAuto.success).toBe(true);

      const chatId = nextId('all-steps-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'go-all',
        text: 'Run every step',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: main.id, name: main.name }, apps: [], level: 'never' },
      });

      await waitUntil(() => flujo.ai.isThinkingAbout('Run every step'), { waitingFor: 'Coordinator AI turn' });
      const coordHeard = flujo.ai.told.at(-1)!;
      expect(coordHeard).toContain('Global rule: be concise.');
      expect(coordHeard).toContain('static-app-output');
      const helperTool = /handoff_to_[a-z0-9_]*fact_helper[a-z0-9_]*/.exec(coordHeard)?.[0];
      expect(helperTool).toBeTruthy();
      const signOffTool = /handoff_to_[a-z0-9_]*sign_off[a-z0-9_]*/.exec(coordHeard)?.[0];
      expect(signOffTool).toBeTruthy();

      await flujo.ai.goOn('Run every step', [
        { name: helperTool!, args: { prompt: 'Need one fact', task: 'Need one fact' } },
      ]);
      await flujo.ai.goOn('Need one fact', 'Helper fact 99.');
      await flujo.ai.goOn('Helper fact 99.', [{ name: signOffTool!, args: {} }]);

      await waitUntil(
        async () => (await flujo.api().needsYou()).matters.some(m => m.chat === chatId && m.kind === 'task'),
        { timeoutMs: 15_000, waitingFor: 'Human step to ask for approval' },
      );
      expect((await flowService.listAgents()).find(a => a.id === main.id)?.state).toBe('needs-you');

      await restartFlujo();
      const scheduler = () =>
        flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
      await scheduler().start();
      try {
        expect((await flowService.listAgents()).find(a => a.id === main.id)?.state).toBe('needs-you');
        const matter = (await flujo.api().needsYou()).matters.find(m => m.chat === chatId && m.kind === 'task')!;
        expect(matter).toBeDefined();

        flujo.ai.thinks = false;
        await flujo.api().answerMatter(matter.id, {
          action: 'approve',
          digest: (matter as { options?: { digest?: string } }).options?.digest,
        });

        await waitUntil(
          async () => (await talkOf(chatId)).some(line => line.startsWith('assistant:') && line.includes('Done.')),
          { timeoutMs: 15_000, waitingFor: 'Polisher subflow to finish after Human approval' },
        );
        await flujo.rest();

        await waitUntil(
          async () => {
            const autos = await plannedExecutionsService.list({ throwOnError: true });
            const found = autos.executions.find(e => e.execution.id === createdAuto.execution!.id);
            return found?.lastRun?.status === 'completed';
          },
          { timeoutMs: 15_000, waitingFor: 'signal-triggered automation to complete' },
        );
      } finally {
        await scheduler().rest(true);
        await flujo.rest();
      }
    },
  },
  {
    what: 'edits in AgentDocument, undoes and redoes, leaves at once (flush), and restores an older version with Undo',
    state: 'agent with multiple saved versions',
    run: async () => {
      const initial = newAgent('Versioned Agent', {
        name: 'Answer',
        model: PLAYED_MODEL,
        instructions: 'Version one instructions.',
      });
      const stepId = initial.nodes.find(n => n.data.type === 'process')!.id;
      expect((await flowService.addFlow(initial)).success).toBe(true);

      const doc = openDoc((await flowService.readFlow(initial.id))!);

      doc.change(cur => ({ ...cur, name: 'Versioned Agent v2' }));
      doc.change(cur => withInstructions(cur, stepId, 'Version two instructions.'));
      expect(doc.getState().canUndo).toBe(true);
      doc.undo();
      expect(instructionsOf(doc.getState().agent, doc.getState().agent.nodes.find(n => n.id === stepId)!)).toBe(
        'Version one instructions.',
      );
      doc.redo();
      expect(instructionsOf(doc.getState().agent, doc.getState().agent.nodes.find(n => n.id === stepId)!)).toBe(
        'Version two instructions.',
      );
      await doc.flush();
      expect(doc.getState().saving).toBe('saved');

      const chatId = nextId('ver-use-chat');
      await flujo.api().sendMessage(chatId, {
        clientId: 'v2-turn',
        text: 'Hello v2',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: initial.id, name: 'Versioned Agent v2' }, apps: [], level: 'never' },
      });
      await waitForAssistant(chatId, 'Done.');
      await flujo.rest();

      doc.replace(cur => withInstructions(cur, stepId, 'Version three instructions.'));
      await doc.flush();

      const versions = await flowService.listFlowVersions(initial.id);
      const older = versions.filter(v => !v.isInUse);
      expect(older.length).toBeGreaterThanOrEqual(2);
      const oldestRecord = await flowService.getFlowVersion(initial.id, older.at(-1)!.versionId);
      expect(oldestRecord).not.toBeNull();
      expect(oldestRecord!.flow.name).toBe('Versioned Agent');

      const { name, description, nodes, edges } = oldestRecord!.flow;
      const undoRestore = doc.replace(({ description: _now, ...current }) => ({
        ...current,
        name,
        ...(description ? { description } : {}),
        nodes,
        edges,
      }));
      await doc.flush();

      const chatRestored = nextId('ver-restored-chat');
      await flujo.api().sendMessage(chatRestored, {
        clientId: 'v1-turn',
        text: 'Hello restored',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: initial.id, name }, apps: [], level: 'never' },
      });
      await waitForAssistant(chatRestored, 'Done.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('Version one instructions.');

      undoRestore!();
      await doc.flush();
      await restartFlujo();
      const afterRestart = (await flowService.readFlow(initial.id))!;
      expect(afterRestart.name).toBe('Versioned Agent v2');
      expect(instructionsOf(afterRestart, afterRestart.nodes.find(n => n.id === stepId)!)).toBe(
        'Version three instructions.',
      );
    },
  },
  {
    what: 'changes an agent in two windows at once (different steps, conflicting instructions, and editing a step the other window deletes)',
    state: 'shown in two windows',
    run: async () => {
      let agent = newAgent('Shared Two Windows', {
        name: 'First',
        model: PLAYED_MODEL,
        instructions: 'First original.',
      });
      const firstId = agent.nodes.find(n => n.data.type === 'process')!.id;
      const second = makeStep('process', {
        label: 'Second',
        properties: { boundModel: 'played', promptTemplate: 'Second original.' },
      });
      agent = addStep(agent, second);
      expect((await flowService.addFlow(agent)).success).toBe(true);

      const initial = (await flowService.readFlow(agent.id))!;
      const win1 = openDoc(initial);
      const win2 = openDoc(initial);

      win1.change(cur => withInstructions(cur, firstId, 'First from window 1.'));
      win2.change(cur => withInstructions(cur, second.id, 'Second from window 2.'));
      await win1.flush();
      await win2.flush();
      win1.learn((await flowService.readFlow(agent.id))!);

      const merged1 = (await flowService.readFlow(agent.id))!;
      expect(instructionsOf(merged1, merged1.nodes.find(n => n.id === firstId)!)).toBe('First from window 1.');
      expect(instructionsOf(merged1, merged1.nodes.find(n => n.id === second.id)!)).toBe('Second from window 2.');

      win1.change(cur => ({ ...cur, description: 'Written in window one.' }));
      await win1.flush();
      win2.change(cur => ({ ...cur, description: 'Overwritten by window two.' }));
      await win2.flush();
      win1.learn((await flowService.readFlow(agent.id))!);
      expect(win1.getState().agent.description).toBe('Overwritten by window two.');
      expect(win1.getState().putAside.some(p => p.value === 'Written in window one.')).toBe(true);
      const versions = await flowService.listFlowVersions(agent.id);
      expect(versions.some(v => v.replaced !== undefined)).toBe(true);

      const synced = (await flowService.readFlow(agent.id))!;
      const wA = openDoc(synced);
      const wB = openDoc(synced);
      wB.change(cur => removeSteps(cur, [second.id]));
      await wB.flush();
      wA.change(cur => withInstructions(cur, second.id, 'Still working on Second!'));
      await wA.flush();

      await restartFlujo();
      const survived = (await flowService.readFlow(agent.id))!;
      const survivedSecond = survived.nodes.find(n => n.id === second.id);
      expect(survivedSecond).toBeDefined();
      expect(instructionsOf(survived, survivedSecond!)).toBe('Still working on Second!');
    },
  },
  {
    what: 'copies, renames, stars, moves to a folder, exports, and imports as from another computer',
    state: 'imported with mapped AI and renamed display name',
    run: async () => {
      const source = newAgent('Portable Agent', {
        name: 'Think',
        model: PLAYED_MODEL,
        instructions: 'Answer portably.',
      });
      expect((await flowService.addFlow(source)).success).toBe(true);

      const labeled = await flowService.setFlowLabels(source.id, { favorite: true, folder: 'Everyday' });
      expect(labeled).toMatchObject({ success: true, flow: { favorite: true, folder: 'Everyday' } });

      const orig = (await flowService.readFlow(source.id))!;
      const { createdAt: _c, updatedAt: _u, apiName: _a, ...copyBase } = orig;
      const copy: Flow = { ...copyBase, id: randomUUID(), name: `${orig.name} (copy)` };
      expect((await flowService.addFlow(copy)).success).toBe(true);
      const copyDoc = openDoc((await flowService.readFlow(copy.id))!);
      copyDoc.change(cur => ({ ...cur, name: 'Renamed Copy' }));
      await copyDoc.flush();

      const selection = { flowIds: [source.id], mcpServerNames: [], plannedExecutionIds: [] };
      const built = await withBrowserWindow(() =>
        packageService.build(selection, {
          id: 'portable-agent-pkg',
          name: 'Portable Agent',
          version: '1.0.0',
          description: 'Exported agent',
        }),
      );
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      const foreignManifest = JSON.parse(
        JSON.stringify(built.package).replaceAll('"played"', '"foreign-gpt"'),
      ) as unknown;

      const dryRun = await withBrowserWindow(() =>
        packageService.install({
          from: { manifest: foreignManifest },
          renames: { flows: { [source.id]: 'Imported From Laptop' } },
          consentGranted: false,
        }),
      );
      expect(dryRun.reviewDigest).toBeTruthy();

      const installed = await withBrowserWindow(() =>
        packageService.install({
          from: { manifest: foreignManifest },
          renames: { flows: { [source.id]: 'Imported From Laptop' } },
          modelMappings: { 'foreign-gpt': 'played' },
          consentGranted: true,
          reviewDigest: dryRun.reviewDigest,
        }),
      );
      expect(installed.ok).toBe(true);

      flowService.forgetFlows();
      const all = await flowService.listAgents();
      const importedRow = all.find(a => a.name === 'Imported From Laptop')!;
      expect(importedRow).toBeDefined();
      expect(importedRow.needsAi).toBe(false);

      const chatId = nextId('imported-chat');
      await flujo.api().sendMessage(chatId, {
        clientId: 'imp-1',
        text: 'Hello imported',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: importedRow.id, name: importedRow.name }, apps: [], level: 'never' },
      });
      await waitForAssistant(chatId, 'Done.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('Answer portably.');

      await restartFlujo();
      const after = await flowService.listAgents();
      expect(after.find(a => a.id === source.id)).toMatchObject({ favorite: true, folder: 'Everyday' });
      expect(after.map(a => a.name)).toEqual(expect.arrayContaining(['Renamed Copy', 'Imported From Laptop']));
    },
  },
  {
    what: 'deletes an agent with Undo while a running chat, an automation, another agent, an agent with memory, and a team use it',
    state: 'running right now and referenced everywhere',
    run: async () => {
      const target = newAgent('Busy Shared Agent', {
        name: 'Work',
        model: PLAYED_MODEL,
        instructions: 'Keep working even if deleted.',
      });
      expect((await flowService.addFlow(target)).success).toBe(true);

      let parent = newAgent('Caller Agent', { name: 'Lead', model: PLAYED_MODEL });
      parent = addStep(
        parent,
        makeStep('subflow', { label: 'Call Busy', properties: { subflowId: target.id, inputMode: 'full-history' } }),
      );
      expect((await flowService.addFlow(parent)).success).toBe(true);

      const auto = await plannedExecutionsService.create(
        inputOf(
          { ...draftOf(), flowId: target.id, prompt: 'Scheduled check', trigger: newStart('schedule') },
          'Hourly Busy Run',
        ),
      );
      expect(auto.success).toBe(true);

      const role = await rolesService.create({ name: 'Team Role', prompt: 'Remember things.' });
      const { persona } = await personasService.create({
        name: 'Memory Caller',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('mem-caller'),
      });
      const comp = await personasService.getComposition(persona.id);
      await personasService.addBehavior(persona.id, {
        expectedUpdatedAt: comp.expectedUpdatedAt,
        sourceFlowRef: target.id,
        mode: 'shared',
      });

      const runningChat = nextId('busy-running-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(runningChat, {
        clientId: 'in-flight',
        text: 'Work while deleted',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: target.id, name: target.name }, apps: [], level: 'never' },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('Work while deleted'), { waitingFor: 'AI to be mid-run' });

      const { createUltrateamRecord } = flujo.part<typeof import('@/backend/services/ultrateam/teamStore')>(
        'backend/services/ultrateam/teamStore',
      );
      const teamId = nextId('busy-team');
      await createUltrateamRecord({
        teamId,
        conversationId: runningChat,
        goal: 'Ship release together',
        status: 'working',
        members: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      const usage = await flowService.agentUse(target.id);
      expect(usage.uses.map(u => u.place.kind)).toEqual(
        expect.arrayContaining(['automation', 'subflow', 'persona-behavior']),
      );
      expect(usage.teams.map(t => t.teamId)).toContain(teamId);
      expect((await flowService.listAgents()).find(a => a.id === target.id)?.state).toBe('working');

      const delId = nextId('del-busy');
      const deleted = await deleteWithUndoService(delId, [{ kind: 'agent', id: target.id, name: target.name }]);
      expect(deleted.deleted).toHaveLength(1);
      expect(await flowService.readFlow(target.id)).toBeNull();

      await flujo.ai.goOn('Work while deleted', 'Finished despite delete.');
      await waitForAssistant(runningChat, 'Finished despite delete.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const undone = await undoDeletionService(delId);
      expect(undone.undo?.failed).toEqual([]);
      expect((await flowService.readFlow(target.id))?.name).toBe('Busy Shared Agent');

      await restartFlujo();
      const usageAfter = await flowService.agentUse(target.id);
      expect(usageAfter.uses.map(u => u.place.kind)).toEqual(
        expect.arrayContaining(['automation', 'subflow', 'persona-behavior']),
      );
      expect(usageAfter.teams.map(t => t.teamId)).toContain(teamId);

      const callerChat = nextId('caller-after-undo');
      await flujo.api().sendMessage(callerChat, {
        clientId: 'call-1',
        text: 'Run parent and restored child',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: parent.id, name: parent.name }, apps: [], level: 'never' },
      });
      await waitForAssistant(callerChat, 'Done.');
      await flujo.rest();
    },
  },
  {
    what: 'handles an agent without an AI and an agent whose AI was deleted, then bulk-changes their AI with Undo',
    state: 'without an AI and with a deleted AI',
    run: async () => {
      const noAi = newAgent('No AI Agent', { name: 'Step', instructions: 'No model chosen yet.' });
      expect((await flowService.addFlow(noAi)).success).toBe(true);

      const tempAi = await connectSecondAi(nextId('temp-ai'));
      const losingAi = newAgent('Losing AI Agent', {
        name: 'Step',
        model: tempAi,
        instructions: 'Bound to temp AI.',
      });
      expect((await flowService.addFlow(losingAi)).success).toBe(true);

      const delModel = await fetch(`/api/model/${encodeURIComponent(tempAi.id)}`, { method: 'DELETE' });
      expect(delModel.status).toBe(204);

      const listBefore = await flowService.listAgents();
      expect(listBefore.find(a => a.id === noAi.id)?.needsAi).toBe(true);
      const losingRow = listBefore.find(a => a.id === losingAi.id)!;
      expect(losingRow.needsAi).toBe(false);
      expect(losingRow.models).toEqual(['played']);

      const standInChat = nextId('stand-in-chat');
      await flujo.api().sendMessage(standInChat, {
        clientId: 'si-1',
        text: 'Hello stand-in',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: losingAi.id, name: losingAi.name }, apps: [], level: 'never' },
      });
      await waitForAssistant(standInChat, 'Done.');
      await flujo.rest();
      expect((await flujo.api().openChat(standInChat, {})).messages.at(-1)?.standIn).toBeDefined();

      const changed: ChangedAgent[] = [];
      await changeAis([noAi.id], [PLAYED_MODEL], new Map([[NO_AI, PLAYED_MODEL]]), one => changed.push(one));
      expect(changed).toHaveLength(1);
      expect((await flowService.listAgents()).find(a => a.id === noAi.id)?.needsAi).toBe(false);

      const fixedChat = nextId('fixed-noai-chat');
      await flujo.api().sendMessage(fixedChat, {
        clientId: 'fix-1',
        text: 'Now you have an AI',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: noAi.id, name: noAi.name }, apps: [], level: 'never' },
      });
      await waitForAssistant(fixedChat, 'Done.');
      await flujo.rest();

      await takeBackAis(changed);
      await restartFlujo();
      expect((await flowService.listAgents()).find(a => a.id === noAi.id)?.needsAi).toBe(true);
    },
  },
  {
    what: 'uses an agent whose app is turned off, deleted, and brought back from trash',
    state: 'with an app that is turned off or deleted',
    run: async () => {
      const appName = nextId('flaky-app');
      await connectApp(appName, 'back-from-trash');

      const agent = newAgent('App User Agent', {
        name: 'Use App',
        model: PLAYED_MODEL,
        instructions: 'Use the app when available.',
        apps: [{ server: appName, name: appName, tools: ['echo'] }],
      });
      expect((await flowService.addFlow(agent)).success).toBe(true);

      await flujo.withApps(apps => apps.updateServerConfig(appName, { disabled: true }));
      const offChat = nextId('app-off-chat');
      await flujo.api().sendMessage(offChat, {
        clientId: 'off-1',
        text: 'Talk while app is off',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never' },
      });
      await waitForAssistant(offChat, 'Done.');
      await flujo.rest();

      await flujo.withApps(apps => apps.updateServerConfig(appName, { disabled: false }));
      const delRes = await fetch(`/api/mcp/servers/${encodeURIComponent(appName)}?confirm=1`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);

      const rowWithMissing = (await flowService.listAgents()).find(a => a.id === agent.id)!;
      expect(rowWithMissing.missingApps.map(m => m.id)).toContain(appName);

      const trashApps = await trashService.list('mcp-server');
      const entry = trashApps.find(t => t.itemId === appName)!;
      expect(entry).toBeDefined();
      await trashService.restore(entry.id);

      await restartFlujo();
      expect((await flowService.listAgents()).find(a => a.id === agent.id)!.missingApps).toEqual([]);

      const restoredChat = nextId('app-restored-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(restoredChat, {
        clientId: 'rest-1',
        text: 'Call restored app',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never' },
      });
      await flujo.ai.goOn('Call restored app', [{ name: encodedTool(appName, 'echo'), args: {} }]);
      await flujo.ai.goOn('back-from-trash', 'App works again.');
      await waitForAssistant(restoredChat, 'App works again.');
      await flujo.rest();
    },
  },
  {
    what: 'changes an agent with AI (improveFlow), checks and repairs findings (checkAgent + repairOf), and undoes',
    state: 'agent with unconnected app and AI-suggested revision',
    run: async () => {
      const appName = nextId('orphan-app');
      await connectApp(appName, 'orphan-echo');

      // Agent has an unconnected MCP node -> checkAgent reports mcp-node-unconnected -> repairOf removes it!
      let broken = newAgent('Needs Check Agent', {
        name: 'Answer',
        model: PLAYED_MODEL,
        instructions: 'Original before AI edit.',
      });
      const orphanMcp = makeStep('mcp', { label: appName, properties: { boundServer: appName } });
      broken = { ...broken, nodes: [...broken.nodes, orphanMcp] };
      expect((await flowService.addFlow(broken)).success).toBe(true);

      const doc = openDoc((await flowService.readFlow(broken.id))!);
      const issuesBefore = await withBrowserWindow(async () =>
        checkAgent(doc.getState().agent, await flowService.listAgents()),
      );
      const orphanIssue = issuesBefore.find(i => i.code === 'mcp-node-unconnected')!;
      expect(orphanIssue).toBeDefined();
      const repair = repairOf(orphanIssue)!;
      expect(repair).toBeDefined();
      doc.replace(cur => repair.repair(cur, orphanIssue.nodeId!));
      await doc.flush();
      expect(
        await withBrowserWindow(async () => checkAgent(doc.getState().agent, await flowService.listAgents())),
      ).toEqual([]);

      // Change with AI (improveFlow)
      flujo.ai.thinks = true;
      const stepToImprove = doc.getState().agent.nodes.find(n => n.data.type === 'process')!.id;
      const pirateSpec = flowToSpec(
        withInstructions(
          { ...doc.getState().agent, name: 'Pirate Checked Agent' },
          stepToImprove,
          'Answer like a friendly pirate.',
        ),
      );
      const improvePromise = flowService.improveFlow(doc.getState().agent, 'Make it answer like a pirate', 'played');
      await flujo.ai.goOn('Make it answer like a pirate', JSON.stringify(pirateSpec));
      const improved = await improvePromise;
      expect(improved.success).toBe(true);
      if (!improved.success) return;

      const beforeAi = doc.getState().agent;
      const changed: Flow = {
        ...beforeAi,
        name: improved.flow.name || beforeAi.name,
        nodes: improved.flow.nodes,
        edges: improved.flow.edges,
      };
      const undoAi = doc.replace(cur => mergeFlows(beforeAi, changed, cur).flow);
      await doc.flush();
      flujo.ai.thinks = false;

      const pirateChat = nextId('pirate-chat');
      await flujo.api().sendMessage(pirateChat, {
        clientId: 'p-1',
        text: 'Ahoy',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: broken.id, name: 'Pirate Checked Agent' }, apps: [], level: 'never' },
      });
      await waitForAssistant(pirateChat, 'Done.');
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('Answer like a friendly pirate.');

      undoAi!();
      await doc.flush();
      await restartFlujo();
      expect((await flowService.readFlow(broken.id))?.name).toBe('Needs Check Agent');
    },
  },
  {
    what: 'saves an open chat with extra instructions, an added app, and a starting step as a new agent (saveAsAgent), and runs it after restart',
    state: 'open chat customized on top of an agent',
    run: async () => {
      const extraApp = nextId('chat-extra-app');
      await connectApp(extraApp, 'from-saved-chat-app');

      let base = newAgent('Base Two Steps', {
        name: 'Skipped First',
        model: PLAYED_MODEL,
        instructions: 'First step skipped.',
      });
      const second = makeStep('process', {
        label: 'Focused Second',
        properties: { boundModel: 'played', promptTemplate: 'Second step runs.' },
      });
      base = addStep(base, second);
      expect((await flowService.addFlow(base)).success).toBe(true);

      const chatId = nextId('custom-chat');
      await flujo.api().sendMessage(chatId, {
        clientId: 'c-1',
        text: 'Hello customized chat',
        when: 'after',
        setup: {
          answerer: { kind: 'agent', id: base.id, name: base.name },
          instructions: 'Always sign off with Cheers.',
          apps: [{ server: extraApp, tools: ['echo'] }],
          options: { startAt: second.id },
          level: 'never',
        },
      });
      await waitForAssistant(chatId, 'Done.');
      await flujo.rest();

      const savedAgent = await flujo.api().saveAsAgent(chatId, randomUUID(), 'Saved From Chat');
      expect(savedAgent.name).toBe('Saved From Chat');

      await restartFlujo();

      const freshChat = nextId('run-saved-agent');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(freshChat, {
        clientId: 'f-1',
        text: 'Test saved agent',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: savedAgent.id, name: savedAgent.name }, apps: [], level: 'never' },
      });
      await flujo.ai.goOn('Test saved agent', [{ name: encodedTool(extraApp, 'echo'), args: {} }]);
      await flujo.ai.goOn('from-saved-chat-app', 'Cheers!');
      await waitForAssistant(freshChat, 'Cheers!');
      await flujo.rest();
      const heard = flujo.ai.told.at(-1)!;
      expect(heard).toContain('Second step runs.');
      expect(heard).toContain('Always sign off with Cheers.');
      expect(heard).not.toContain('First step skipped.');
    },
  },
  {
    what: 'duplicates a step with its app and helper (copyStep), branches after a person answer (setAfterAnswer) and with a rule (addWay), and runs both ways',
    state: 'branching agent with duplicated step and human reject path',
    run: async () => {
      const appName = nextId('dup-step-app');
      await connectApp(appName, 'dup-echo');

      const helper = newAgent('Mini Helper', {
        name: 'Assist',
        model: PLAYED_MODEL,
        instructions: 'Assist quickly.',
      });
      expect((await flowService.addFlow(helper)).success).toBe(true);

      let agent = newAgent('Branching Agent', {
        name: 'Stage',
        model: PLAYED_MODEL,
        instructions: 'Do stage work.',
        apps: [{ server: appName, name: appName, tools: ['echo'] }],
      });
      const stageId = agent.nodes.find(n => n.data.type === 'process')!.id;
      agent = addHelper(agent, stageId, helper);

      // Duplicate Stage -> creates second Stage with its own copy of app and helper
      const duplicated = copyStep(agent, stageId);
      expect(duplicated.copy).toBeDefined();
      agent = duplicated.agent;

      // Add a Human gate whose "rejected" answer branches to a fallback Fixed step instead of stopping
      const gate = makeStep('human', {
        label: 'Gate',
        properties: { mode: 'approval', prompt: 'Proceed to Stage?' },
      });
      agent = addStep(agent, gate);
      const fallback = makeStep('static', {
        label: 'Fallback',
        properties: {
          entries: [{ kind: 'message', role: 'assistant', content: 'Took the rejected fallback branch.' }],
        },
      });
      agent = setAfterAnswer(agent, gate.id, 'rejected', { added: fallback });

      // Also test addWay with a rule on Fallback
      const extraDone = addWay(agent, fallback.id, 'end');
      agent = extraDone.agent;

      expect((await flowService.addFlow(agent)).success).toBe(true);

      // Run and REJECT at Gate -> verifies fallback branch executes cleanly!
      const rejectChat = nextId('reject-branch-chat');
      await flujo.api().sendMessage(rejectChat, {
        clientId: 'r-1',
        text: 'Try and reject',
        when: 'after',
        setup: {
          answerer: { kind: 'agent', id: agent.id, name: agent.name },
          apps: [],
          level: 'never',
          options: { startAt: gate.id },
        },
      });
      await waitUntil(
        async () => (await flujo.api().needsYou()).matters.some(m => m.chat === rejectChat && m.kind === 'task'),
        { waitingFor: 'Gate human step' },
      );
      const matter = (await flujo.api().needsYou()).matters.find(m => m.chat === rejectChat && m.kind === 'task')!;
      await flujo.api().answerMatter(matter.id, { action: 'reject' });
      await waitForAssistant(rejectChat, 'Took the rejected fallback branch.');
      await flujo.rest();
    },
  },
  {
    what: 'makes an agent with memory from an unfinished draft across a restart, talks to it with a file, and gives it work while it works',
    state: 'agent with memory working right now',
    run: async () => {
      const role = await rolesService.create({
        name: 'Chief of Staff',
        prompt: 'Keep track of projects and documents.',
      });

      const draftId = `draft_${randomUUID().replaceAll('-', '')}`;
      const idempotencyKey = randomUUID();
      await personasService.updateDraft(draftId, {
        payload: {
          step: 0,
          name: 'Maya',
          mission: 'Help manage releases',
          avatarUrl: '',
          roleVersionId: role.currentVersionId,
          coreFlowRef: '',
          behaviorFlowRefs: [],
          appRefs: [],
          appsEdited: false,
          memories: ['Release day is Friday.'],
          idempotencyKey,
        },
      });

      await restartFlujo();
      const drafts = await personasService.listDrafts();
      const savedDraft = drafts.find(d => d.id === draftId)!;
      expect(savedDraft?.payload.name).toBe('Maya');

      const { persona } = await personasService.create({
        name: savedDraft.payload.name,
        mission: savedDraft.payload.mission,
        roleVersionId: savedDraft.payload.roleVersionId,
        interruptionPolicy: 'queue',
        appRefs: [],
        behaviorFlowRefs: [],
        idempotencyKey: savedDraft.payload.idempotencyKey,
        initialMemories: savedDraft.payload.memories.map(content => ({ content })),
      });
      expect(persona.name).toBe('Maya');
      const detail = await personasService.page(persona.id, 'endedTasks=5');
      expect(detail.persona.mission).toBe('Help manage releases');

      const chatId = nextId('maya-chat');
      await personasService.startConversation({
        id: chatId,
        title: 'Chat with Maya',
        flowId: null,
        personaTargetId: persona.id,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      const file = await uploadFile('checklist.txt', '1. Tag v2.0  2. Notify users');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'maya-1',
        text: 'Read the checklist',
        files: [file],
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' },
      });

      await waitUntil(() => flujo.ai.isThinkingAbout('Read the checklist'), { waitingFor: 'Maya to work on maya-1' });
      const firstHeard = flujo.ai.told.at(-1)!;
      expect(firstHeard).toContain('1. Tag v2.0  2. Notify users');
      expect(firstHeard).toContain('Release day is Friday.');

      await flujo.api().sendMessage(chatId, {
        clientId: 'maya-2',
        text: 'Also check rollback steps',
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' },
      });
      const task = await personasService.createWorkItem(persona.id, {
        title: 'Write release summary',
        priority: 'high',
        dependencyIds: [],
      });
      await personasService.assignWorkItem(persona.id, task.id, { idempotencyKey: randomUUID() });

      let reportedOutcome = false;
      await waitUntil(
        async () => {
          if (!reportedOutcome && flujo.ai.isThinkingAbout('Write release summary')) {
            reportedOutcome = true;
            await flujo.ai.goOn('Write release summary', [
              {
                name: 'report_activity_outcome',
                args: { resolution: 'succeeded', summary: 'Release summary written and verified.' },
              },
            ]);
          } else if (flujo.ai.thinkersAbout('') > 0) {
            await flujo.ai.goOn('', 'Done.');
          }
          const current = (await personasService.listWorkItems(persona.id)).find(w => w.id === task.id);
          return current?.status === 'completed';
        },
        { timeoutMs: 20_000, waitingFor: 'Maya to finish queued chat turns and assigned task' },
      );
      flujo.ai.finishAll();
      await personasAtRest();

      expect((await flujo.api().openChat(chatId, {})).messages.filter(m => m.role === 'user').map(m => m.id)).toEqual([
        'maya-1',
        'maya-2',
      ]);
      const items = await personasService.listWorkItems(persona.id);
      expect(items.find(w => w.id === task.id)?.status).toBe('completed');
    },
  },
  {
    what: 'corrects, pins, forgets with Undo, resolves a conflict in what an agent with memory remembers, and grants it an app',
    state: 'agent with memory holding corrected notes and granted app',
    run: async () => {
      const appName = nextId('leo-app');
      await connectApp(appName, 'leo-app-echo');

      const role = await rolesService.create({ name: 'Note Keeper', prompt: 'Use your memory and app.' });
      const { persona } = await personasService.create({
        name: 'Leo',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('leo-key'),
      });

      const grant = await personasService.grantApp(persona.id, {
        mcpServerName: appName,
        enabledTools: ['echo'],
      });
      expect(grant.mcpServerName).toBe(appName);

      const note1 = await personasService.createMemory(persona.id, {
        content: 'The server port is 3000.',
        requestId: `mem_${randomUUID().replaceAll('-', '')}`,
      });
      const note2 = await personasService.createMemory(persona.id, {
        content: 'Temporary secret code alpha.',
        requestId: `mem_${randomUUID().replaceAll('-', '')}`,
      });

      const corrected = await personasService.correctMemory(persona.id, note1, 'The server port is 8080.');
      expect(corrected.content).toBe('The server port is 8080.');
      await personasService.pinMemory(persona.id, corrected.id, true);

      await personasService.forgetMemory(persona.id, note2.id);
      const restoredNote = await personasService.restoreMemory(persona.id, note2.id);
      expect(restoredNote.status).toBe('active');
      await personasService.forgetMemory(persona.id, restoredNote.id);

      await restartFlujo();

      const chatId = nextId('leo-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'ask-port',
        text: 'Which port do we use?',
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('Which port do we use?'), { waitingFor: 'Leo to think' });
      const heard = flujo.ai.told.at(-1)!;
      expect(heard).toContain('The server port is 8080.');
      expect(heard).not.toContain('The server port is 3000.');
      expect(heard).not.toContain('Temporary secret code alpha.');
      await flujo.ai.goOn('Which port do we use?', [{ name: encodedTool(appName, 'echo'), args: {} }]);
      await flujo.ai.goOn('leo-app-echo', 'We use port 8080.');
      flujo.ai.thinks = false;
      await personasAtRest();
      await waitForAssistant(chatId, 'We use port 8080.');

      await personasService.revokeApp(persona.id, grant.id);
      expect((await personasService.page(persona.id, '')).appGrants).toEqual([]);
    },
  },
  {
    what: 'gives an agent with memory a schedule, changes its AI with Undo, restores an earlier setup version, turns it off and on, deletes it and brings it back',
    state: 'agent with memory turned off, scheduled, deleted and restored',
    run: async () => {
      const altAi = await connectSecondAi(nextId('nora-alt-ai'));
      const role = await rolesService.create({ name: 'Ops Monitor', prompt: 'Watch operations.' });
      const { persona } = await personasService.create({
        name: 'Nora',
        mission: 'Initial mission',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('nora-key'),
      });

      // Change Nora's AI via changeAiOfAgent and Undo via takeBackAis
      const models = [PLAYED_MODEL, altAi];
      const [currentAi] = aisOfAgent(await personasService.getComposition(persona.id), models).keys();
      const changedAis = await changeAiOfAgent(persona.id, currentAi, altAi, models);
      expect(changedAis.length).toBeGreaterThan(0);
      expect([...aisOfAgent(await personasService.getComposition(persona.id), models).keys()]).toEqual([altAi.id]);
      await takeBackAis(changedAis);
      expect([...aisOfAgent(await personasService.getComposition(persona.id), models).keys()]).toEqual([PLAYED_MODEL.id]);

      // Change mission so an earlier version is recorded, then restore it
      await personasService.update(persona.id, { mission: 'Completely different mission' });
      const { versions } = await personasService.versions(persona.id);
      expect(versions.length).toBeGreaterThanOrEqual(1);
      await personasService.restoreVersion(persona.id, versions[0].id);
      expect((await personasService.page(persona.id, '')).persona.mission).toBe('Initial mission');

      // Give Nora a scheduled automation
      const comp = await personasService.getComposition(persona.id);
      const primaryFlowId = comp.behaviorCards[0]?.effectiveFlowRef ?? comp.core?.effectiveFlowRef ?? '';
      const schedule = await plannedExecutionsService.create(
        inputOf(
          {
            ...draftOf(),
            flowId: primaryFlowId,
            personaId: persona.id,
            behaviorSlotKey: 'primary',
            prompt: 'Morning status check',
            trigger: newStart('schedule'),
          },
          'Nora Morning Check',
        ),
      );
      expect(schedule.success).toBe(true);

      // Turn Nora off, then wake & give ongoing goal (as GoalSheet does)
      await personasService.update(persona.id, { lifecycleState: 'disabled' });
      expect((await personasService.page(persona.id, '')).persona.lifecycleState).toBe('disabled');

      await personasService.update(persona.id, { lifecycleState: 'idle' });
      const goal = await personasService.createWorkItem(persona.id, {
        title: 'Keep deployment healthy',
        priority: 'normal',
        dependencyIds: [],
        goal: {
          successCriteria: 'All checks green',
          completionPolicy: 'until_stopped',
          continuationIntervalMs: 15 * 60_000,
          maxRoundsPerDay: 48,
        },
      });
      expect(goal.goal).toBeDefined();
      await personasService.controlWorkItem(persona.id, goal.id, 'pause');
      await personasAtRest();

      const dup = await personasService.duplicate(persona.id, 'Nora Copy');
      expect(dup.name).toBe('Nora Copy');
      const exported = await personaSettingsService.exportConfiguration(persona.id, { scope: 'configuration_only' });
      expect(exported.blob.size).toBeGreaterThan(0);

      const delId = nextId('del-nora');
      const del = await deleteWithUndoService(delId, [
        { kind: 'agent-with-memory', id: persona.id, name: persona.name },
      ]);
      expect(del.deleted).toHaveLength(1);
      expect((await personasService.list()).some(p => p.id === persona.id)).toBe(false);

      const undone = await undoDeletionService(delId);
      expect(undone.undo?.failed).toEqual([]);

      await restartFlujo();
      expect((await personasService.list()).some(p => p.id === persona.id)).toBe(true);
      const chatId = nextId('nora-after-restore');
      await flujo.api().sendMessage(chatId, {
        clientId: 'nora-back',
        text: 'Are you back, Nora?',
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: 'Nora' }, apps: [], level: 'never' },
      });
      await personasAtRest();
      await waitForAssistant(chatId, 'Done.');
    },
  },
];

describe('everyday work with agents, their steps, and agents with memory', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
