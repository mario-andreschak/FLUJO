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
];

describe('everyday work with agents, their steps, and agents with memory', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
